"""Симуляция рейса (ARCHITECTURE §10). Чистая логика без ввода-вывода.

Симуляция — модель по расписанию расчёта, а не реальный полёт и не управление транспортом.

Основные понятия:

- **источник расписания** (``ScheduleSource``) — циклы с фазами, линия движения (``LineString``, от пункта
  отправления к пункту назначения), вид транспорта и ``vehicle_id``, воздушный маршрут, участки линии в модельных
  зонах без связи, необязательный ``start_at``. ``advance`` от вида транспорта не зависит: ему нужны фазы и линия;
- **состояние** (``SimState``, хранится JSON в ``simulations.state_json``) — статус, ускорение, якорь времени
  (``anchor_wall``, ``anchor_model_s``), связь, последняя полученная телеметрия, номер последнего события,
  индекс следующего пункта шкалы событий, скрытые события, снимок источника;
- **шкала событий** (``timeline``) — все события рейса, заранее вычисленные из источника по возрастанию модельного
  времени. ``advance`` выдаёт пункты шкалы, модельное время которых пройдено.

Время на входе всех функций — параметр ``now`` (aware ``datetime``, UTC): тесты подставляют своё.
Функции не меняют переданное состояние, а возвращают новое.
"""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict

from app.domain import geo
from app.domain.models import (
    AirRoute,
    CalculationResult,
    CommZone,
    FlightStatus,
    ForwardCargoStatus,
    LineString,
    LinkState,
    Mode,
    PhaseKind,
    PlannedPosition,
    ReturnCargoStatus,
    SimEventType,
    SimulationRunStatus,
    Telemetry,
)

# ---------------------------------------------------------------------------
# Источник расписания
# ---------------------------------------------------------------------------


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SourcePhase(_Model):
    kind: PhaseKind
    start_s: float
    end_s: float


class SourceCycle(_Model):
    """Цикл расписания. ``index`` начинается с 1; фазы — последовательно, без разрывов."""

    index: int
    forward_units: int
    forward_kg: float
    return_units: int
    return_kg: float
    phases: list[SourcePhase]

    @property
    def start_s(self) -> float:
        return self.phases[0].start_s

    @property
    def end_s(self) -> float:
        return self.phases[-1].end_s


class SourceCommSegment(_Model):
    """Участок линии движения внутри модельной зоны без связи, доли пути от пункта отправления."""

    zone_id: str
    zone_name: str
    from_fraction: float
    to_fraction: float


class ScheduleSource(_Model):
    """Всё, что нужно симуляции; снимок хранится в состоянии и дальше не меняется."""

    mode: Mode
    vehicle_id: str
    origin_id: str
    origin_name: str
    destination_id: str
    destination_name: str
    cycles: list[SourceCycle]
    line: LineString
    """Линия движения маркера: воздушный маршрут для дрона и вертолёта, дорожный — для автомобиля."""
    air_route: AirRoute
    comm_segments: list[SourceCommSegment]
    """Участки ``line`` в модельных зонах без связи, по возрастанию ``from_fraction``."""
    return_ready_s: float | None = None
    """Готовность обратного груза (модельные секунды); ``None`` — обратного груза нет или неизвестно."""
    start_at: datetime | None = None
    """Старт плана: момент события = ``start_at + model_time_s``. У симуляции расчёта — ``None``."""

    @property
    def model_end_s(self) -> float:
        return self.cycles[-1].end_s


class SourceUnavailable(Exception):
    """Источник расписания построить нельзя (транспорт не проходит проверку, нет линии…). Сообщение — по-русски."""


MODE_NAMES: dict[Mode, str] = {"drone": "Дрон", "car": "Автомобиль", "helicopter": "Вертолёт"}


def validate_source(source: ScheduleSource) -> None:
    if not source.cycles:
        raise SourceUnavailable("В расписании нет ни одного цикла — симуляция недоступна")
    t = source.cycles[0].start_s
    for cycle in source.cycles:
        if not cycle.phases:
            raise SourceUnavailable(f"В цикле {cycle.index} нет фаз — симуляция недоступна")
        for phase in cycle.phases:
            if phase.end_s < phase.start_s or abs(phase.start_s - t) > 1e-6:
                raise SourceUnavailable("Фазы расписания идут не последовательно — симуляция недоступна")
            t = phase.end_s
    if len(source.line.coordinates) < 2:
        raise SourceUnavailable("Нет линии маршрута — симуляция недоступна")


def comm_segments_for_line(line: LineString, zones: Sequence[CommZone]) -> list[SourceCommSegment]:
    """Участки произвольной линии (например, дорожной) внутри модельных зон без связи."""
    coords = [(lon, lat) for lon, lat in line.coordinates]
    out: list[SourceCommSegment] = []
    for zone in zones:
        for f_from, f_to in geo.polyline_circle_fractions(coords, (zone.center_lon, zone.center_lat), zone.radius_m):
            out.append(SourceCommSegment(zone_id=zone.id, zone_name=zone.name, from_fraction=f_from, to_fraction=f_to))
    out.sort(key=lambda s: s.from_fraction)
    return out


def _status_reasons(findings: Sequence[Any]) -> str:
    reasons = [f.message for f in findings if f.severity in ("fail", "insufficient")]
    return "; ".join(reasons) if reasons else "причина не указана"


def source_from_result(
    result: CalculationResult,
    mode: Mode,
    comm_zones: Sequence[CommZone],
    start_at: datetime | None = None,
) -> ScheduleSource:
    """Источник расписания из результата расчёта для выбранного вида транспорта.

    Для сценария расчёта — ``mode = "drone"``; для плана рейса — транспорт плана и результат выбранного варианта
    из снимка. ``SourceUnavailable`` — транспорт не проходит проверку, нет расписания или нет линии маршрута.
    """
    vr = getattr(result.vehicles, mode)
    name = MODE_NAMES[mode]
    if vr.status == "fail":
        raise SourceUnavailable(f"{name} не проходит проверку модели — симуляция недоступна: {_status_reasons(vr.findings)}")
    if vr.status != "pass":
        raise SourceUnavailable(
            f"{name}: недостаточно данных для проверки модели — симуляция недоступна: {_status_reasons(vr.findings)}"
        )
    if not vr.cycles:
        raise SourceUnavailable(f"{name}: в результате нет расписания — симуляция недоступна")
    resolved = result.resolved
    air = resolved.drone_air_route if mode == "drone" else resolved.air_route
    if mode == "car":
        road = resolved.road_route
        if road.status != "ok" or road.geometry is None:
            raise SourceUnavailable("Маршрут по дорогам не найден — симуляция автомобиля недоступна")
        line = road.geometry
        segments = comm_segments_for_line(line, comm_zones)
    else:
        line = air.geometry
        names = {z.id: z.name for z in comm_zones}
        segments = [
            SourceCommSegment(
                zone_id=s.zone_id, zone_name=names.get(s.zone_id, s.zone_id),
                from_fraction=s.from_fraction, to_fraction=s.to_fraction,
            )
            for s in air.comm_segments
        ]
    cycles = [
        SourceCycle(
            index=c.index, forward_units=c.forward_units, forward_kg=c.forward_kg, return_units=c.return_units,
            return_kg=c.return_kg, phases=[SourcePhase(kind=p.kind, start_s=p.start_s, end_s=p.end_s) for p in c.phases],
        )
        for c in vr.cycles
    ]
    has_return = any(c.return_units > 0 for c in cycles)
    source = ScheduleSource(
        mode=mode,
        vehicle_id=vr.vehicle_id,
        origin_id=resolved.origin.id,
        origin_name=resolved.origin.name,
        destination_id=resolved.destination.id,
        destination_name=resolved.destination.name,
        cycles=cycles,
        line=line,
        air_route=air,
        comm_segments=segments,
        return_ready_s=resolved.return_cargo.ready_s if has_return and resolved.return_cargo is not None else None,
        start_at=start_at,
    )
    validate_source(source)
    return source


# ---------------------------------------------------------------------------
# Положение и состояние рейса на модельный момент
# ---------------------------------------------------------------------------

MOVING: frozenset[PhaseKind] = frozenset({"outbound", "inbound"})
AT_DESTINATION: frozenset[PhaseKind] = frozenset({"unload", "site_charge", "wait_return", "load"})
"""Остальные фазы (``prep``, ``wait_forward``, ``handover``, ``service``) проходят в пункте отправления."""


class FlightSnapshot(_Model):
    """Истинное (модельное) состояние рейса на момент ``model_time_s``."""

    model_time_s: float
    position: tuple[float, float]
    flight_status: FlightStatus
    cycle_index: int | None
    phase: PhaseKind | None
    phase_progress: float | None
    route_fraction: float | None
    forward_cargo: ForwardCargoStatus
    return_cargo: ReturnCargoStatus
    forward_delivered_units: int
    return_handed_over_kg: float
    forward_delivered_kg: float | None = None
    """Передано прямого груза, кг; ``None`` — состояние сохранено до появления поля."""


def flight_status_for(source: ScheduleSource, cycle: SourceCycle, phase: PhaseKind) -> FlightStatus:
    """Состояние рейса по фазе (§10). ``wait_forward`` — ожидание груза на базе перед вылетом → ``preparing``;
    ``handover`` — передача на базе после обратного плеча → ``returning``; ``service`` последнего цикла →
    ``completed``, других циклов → ``preparing``."""
    if phase in ("prep", "wait_forward"):
        return "preparing"
    if phase == "outbound":
        return "to_site"
    if phase in ("unload", "site_charge", "load"):
        return "arrived"
    if phase == "wait_return":
        return "waiting_return"
    if phase in ("inbound", "handover"):
        return "returning"
    # service
    return "completed" if cycle.index == source.cycles[-1].index else "preparing"


def _point(coords: Sequence[Sequence[float]], fraction: float) -> tuple[float, float]:
    lon, lat = geo.point_along_polyline([(c[0], c[1]) for c in coords], fraction)
    return (lon, lat)


def _origin(source: ScheduleSource) -> tuple[float, float]:
    c = source.line.coordinates[0]
    return (c[0], c[1])


def _destination(source: ScheduleSource) -> tuple[float, float]:
    c = source.line.coordinates[-1]
    return (c[0], c[1])


def _phase_end(kind: PhaseKind, *, first: bool, cycles: Sequence[SourceCycle]) -> float | None:
    """Конец первой (``first``) или последней фазы вида ``kind`` в циклах."""
    ends = [p.end_s for c in cycles for p in c.phases if p.kind == kind]
    if not ends:
        return None
    return ends[0] if first else ends[-1]


def _phase_start(cycles: Sequence[SourceCycle], kind: PhaseKind) -> float | None:
    for c in cycles:
        for p in c.phases:
            if p.kind == kind:
                return p.start_s
    return None


def _cargo(source: ScheduleSource, t: float) -> tuple[ForwardCargoStatus, ReturnCargoStatus, int, float, float]:
    fwd_cycles = [c for c in source.cycles if c.forward_units > 0]
    ret_cycles = [c for c in source.cycles if c.return_units > 0]

    delivered_units = 0
    delivered_kg = 0.0
    for c in fwd_cycles:
        end = next((p.end_s for p in c.phases if p.kind == "unload"), None)
        if end is not None and end <= t:
            delivered_units += c.forward_units
            delivered_kg += c.forward_kg
    first_out = _phase_start(fwd_cycles, "outbound")
    last_delivery = _phase_end("unload", first=False, cycles=fwd_cycles)
    forward: ForwardCargoStatus
    if first_out is None or t < first_out:
        forward = "waiting"
    elif last_delivery is not None and t < last_delivery:
        forward = "in_transit"
    else:
        forward = "delivered"

    handed_kg = 0.0
    for c in ret_cycles:
        end = next((p.end_s for p in c.phases if p.kind == "handover"), None)
        if end is not None and end <= t:
            handed_kg += c.return_kg
    ret: ReturnCargoStatus
    if not ret_cycles:
        ret = "none"
    else:
        first_loaded = _phase_end("load", first=True, cycles=ret_cycles)
        last_handover = _phase_end("handover", first=False, cycles=ret_cycles)
        ready = source.return_ready_s
        if ready is None:
            ready = _phase_end("wait_return", first=True, cycles=ret_cycles) or 0.0
        if first_loaded is None or t < first_loaded:
            ret = "awaiting_ready" if t < ready else "awaiting_loading"
        elif last_handover is not None and t < last_handover:
            ret = "returning"
        else:
            ret = "handed_over"
    return forward, ret, delivered_units, handed_kg, delivered_kg


def snapshot_at(source: ScheduleSource, t: float) -> FlightSnapshot:
    """Состояние рейса по расписанию на модельный момент ``t`` (без учёта статуса симуляции)."""
    forward, ret, delivered_units, handed_kg, delivered_kg = _cargo(source, t)
    if t >= source.model_end_s:
        return FlightSnapshot(
            model_time_s=source.model_end_s, position=_origin(source), flight_status="completed",
            cycle_index=source.cycles[-1].index, phase=None, phase_progress=None, route_fraction=None,
            forward_cargo=forward, return_cargo=ret, forward_delivered_units=delivered_units,
            return_handed_over_kg=handed_kg, forward_delivered_kg=delivered_kg,
        )
    t = max(t, source.cycles[0].start_s)
    current = next(
        ((c, p) for c in source.cycles for p in c.phases if p.start_s <= t < p.end_s),
        None,
    )
    if current is None:  # t попало на стык нулевых фаз — берём последнюю начавшуюся
        candidates = [(c, p) for c in source.cycles for p in c.phases if p.start_s <= t]
        current = candidates[-1] if candidates else (source.cycles[0], source.cycles[0].phases[0])
    cycle, phase = current
    duration = phase.end_s - phase.start_s
    progress = 1.0 if duration <= 0 else min(1.0, max(0.0, (t - phase.start_s) / duration))
    route_fraction: float | None = None
    if phase.kind == "outbound":
        route_fraction = progress
        position = _point(source.line.coordinates, progress)
    elif phase.kind == "inbound":
        route_fraction = 1.0 - progress
        position = _point(source.line.coordinates, route_fraction)
    elif phase.kind in AT_DESTINATION:
        position = _destination(source)
    else:
        position = _origin(source)
    return FlightSnapshot(
        model_time_s=t, position=position, flight_status=flight_status_for(source, cycle, phase.kind),
        cycle_index=cycle.index, phase=phase.kind, phase_progress=progress, route_fraction=route_fraction,
        forward_cargo=forward, return_cargo=ret, forward_delivered_units=delivered_units,
        return_handed_over_kg=handed_kg, forward_delivered_kg=delivered_kg,
    )


# ---------------------------------------------------------------------------
# Шкала событий рейса
# ---------------------------------------------------------------------------

Boundary = Literal["start", "end"]


@dataclass(frozen=True)
class TimelineItem:
    model_time_s: float
    type: SimEventType
    message: str
    payload: dict[str, Any]


def _part(source: ScheduleSource, cycle: SourceCycle, forward: bool) -> str:
    """« — часть 2 из 3», если груз направления везётся частями (делимый груз делится по весу, §7.2)."""
    legs = [c.index for c in source.cycles if (c.forward_units if forward else c.return_units) > 0]
    if len(legs) <= 1 or cycle.index not in legs:
        return ""
    return f" — часть {legs.index(cycle.index) + 1} из {len(legs)}"


def _kg(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return text.replace(".", ",")


def _depart_word(mode: Mode) -> str:
    return "выезд" if mode == "car" else "вылет"


def _moment(source: ScheduleSource, t: float) -> str | None:
    if source.start_at is None:
        return None
    return (source.start_at + timedelta(seconds=t)).isoformat()


def _cycle_flags(source: ScheduleSource, cycle: SourceCycle) -> dict[str, Any]:
    fwd = [c.index for c in source.cycles if c.forward_units > 0]
    ret = [c.index for c in source.cycles if c.return_units > 0]
    return {
        "cycles_count": len(source.cycles),
        "cycle_has_forward": cycle.forward_units > 0,
        "first_forward_cycle": bool(fwd) and cycle.index == fwd[0],
        "last_forward_cycle": bool(fwd) and cycle.index == fwd[-1],
        "cycle_has_return": cycle.return_units > 0,
        "first_return_cycle": bool(ret) and cycle.index == ret[0],
        "last_return_cycle": bool(ret) and cycle.index == ret[-1],
        "last_cycle": cycle.index == source.cycles[-1].index,
    }


def _payload(
    source: ScheduleSource, cycle: SourceCycle, phase: PhaseKind, boundary: Boundary | None, t: float, **extra: Any
) -> dict[str, Any]:
    flags = _cycle_flags(source, cycle)
    payload: dict[str, Any] = {
        "cycle_index": cycle.index,
        "phase": phase,
        "boundary": boundary,
        **flags,
        "first_forward_outbound": phase == "outbound" and boundary == "start" and flags["first_forward_cycle"],
        "first_return_load": phase == "load" and flags["first_return_cycle"],
        "last_return_handover": phase == "handover" and flags["last_return_cycle"],
        **extra,
    }
    at = _moment(source, t)
    if at is not None:
        payload["at"] = at
    return payload


def _phase_message(source: ScheduleSource, cycle: SourceCycle, kind: PhaseKind) -> str:
    n = f"Цикл {cycle.index}"
    dest = source.destination_name
    origin = source.origin_name
    if kind == "prep":
        return f"{n} из {len(source.cycles)}: подготовка транспорта"
    if kind == "wait_forward":
        return f"{n}: ожидание готовности прямого груза"
    if kind == "outbound":
        what = "с грузом" if cycle.forward_units > 0 else "без груза"
        return f"{n}: {_depart_word(source.mode)} {what} — {origin} → {dest}"
    if kind == "unload":
        return f"{n}: прибытие — {dest}, передача прямого груза"
    if kind == "site_charge":
        return f"{n}: зарядка на площадке — {dest}"
    if kind == "wait_return":
        return f"{n}: ожидание готовности обратного груза"
    if kind == "load":
        return f"{n}: погрузка обратного груза"
    if kind == "inbound":
        what = "с обратным грузом" if cycle.return_units > 0 else "порожнем"
        return f"{n}: отправление {what} — {dest} → {origin}"
    if kind == "handover":
        return f"{n}: прибытие — {origin}, передача обратного груза"
    # service
    arrived = "" if any(p.kind == "handover" for p in cycle.phases) else f"прибытие — {origin}, "
    return f"{n}: {arrived}обслуживание транспорта"


def _zone_items(source: ScheduleSource, cycle: SourceCycle, phase: SourcePhase) -> list[TimelineItem]:
    """Вход и выход из модельных зон без связи на плече (по плану; связь в симуляции переключает пользователь)."""
    items: list[tuple[float, TimelineItem]] = []
    duration = phase.end_s - phase.start_s
    for seg in source.comm_segments:
        if phase.kind == "outbound":
            enter_p, exit_p = seg.from_fraction, seg.to_fraction
        else:
            enter_p, exit_p = 1.0 - seg.to_fraction, 1.0 - seg.from_fraction
        for kind, p in (("comm_zone_entered", enter_p), ("comm_zone_exited", exit_p)):
            if kind == "comm_zone_exited" and p >= 1.0 - 1e-9:
                continue  # зона накрывает конечную точку плеча — выход не наступает на этом плече
            t = phase.start_s + p * duration
            verb = "вход в зону" if kind == "comm_zone_entered" else "выход из зоны"
            items.append((t, TimelineItem(
                model_time_s=t,
                type=kind,  # type: ignore[arg-type]
                message=f"Цикл {cycle.index}: по плану маршрута — {verb} «{seg.zone_name}»",
                payload=_payload(source, cycle, phase.kind, None, t, zone_id=seg.zone_id, route_fraction=(
                    p if phase.kind == "outbound" else 1.0 - p)),
            )))
    items.sort(key=lambda x: x[0])
    return [i for _, i in items]


def timeline(source: ScheduleSource) -> list[TimelineItem]:
    """Все события рейса по возрастанию модельного времени; при равном времени — в порядке хода рейса.

    На каждую фазу — событие начала (``cycle_started`` для ``prep``, иначе ``phase_started``). Концы фаз, важные
    для грузов: ``unload`` → ``forward_delivered``, ``load`` → ``return_loaded``, ``handover`` →
    ``return_handed_over``, ``service`` последнего цикла → ``flight_completed``. Внутри ``outbound`` / ``inbound`` —
    ``comm_zone_entered`` / ``comm_zone_exited``.
    """
    out: list[TimelineItem] = []
    last = source.cycles[-1]
    for cycle in source.cycles:
        for phase in cycle.phases:
            kind = phase.kind
            if kind == "prep":
                out.append(TimelineItem(phase.start_s, "cycle_started", _phase_message(source, cycle, kind),
                                        _payload(source, cycle, kind, "start", phase.start_s)))
            else:
                out.append(TimelineItem(phase.start_s, "phase_started", _phase_message(source, cycle, kind),
                                        _payload(source, cycle, kind, "start", phase.start_s)))
            if kind in MOVING:
                out.extend(_zone_items(source, cycle, phase))
            end = phase.end_s
            if kind == "unload":
                is_last = _cycle_flags(source, cycle)["last_forward_cycle"]
                tail = ". Прямой груз доставлен полностью" if is_last else ""
                out.append(TimelineItem(end, "forward_delivered",
                                        f"Цикл {cycle.index}: прямой груз передан{_part(source, cycle, True)}, "
                                        f"{_kg(cycle.forward_kg)} кг{tail}",
                                        _payload(source, cycle, kind, "end", end, units=cycle.forward_units,
                                                 kg=cycle.forward_kg)))
            elif kind == "load":
                out.append(TimelineItem(end, "return_loaded",
                                        f"Цикл {cycle.index}: обратный груз погружен{_part(source, cycle, False)}, "
                                        f"{_kg(cycle.return_kg)} кг",
                                        _payload(source, cycle, kind, "end", end, units=cycle.return_units,
                                                 kg=cycle.return_kg)))
            elif kind == "handover":
                is_last = _cycle_flags(source, cycle)["last_return_cycle"]
                tail = ". Обратный груз передан полностью" if is_last else ""
                out.append(TimelineItem(end, "return_handed_over",
                                        f"Цикл {cycle.index}: обратный груз передан{_part(source, cycle, False)}, "
                                        f"{_kg(cycle.return_kg)} кг{tail}",
                                        _payload(source, cycle, kind, "end", end, units=cycle.return_units,
                                                 kg=cycle.return_kg)))
            elif kind == "service" and cycle.index == last.index:
                out.append(TimelineItem(end, "flight_completed", "Рейс по модели завершён: транспорт свободен",
                                        _payload(source, cycle, kind, "end", end)))
    # Стабильная сортировка: при равном времени сохраняется порядок хода рейса.
    return sorted(out, key=lambda i: i.model_time_s)


# ---------------------------------------------------------------------------
# Состояние симуляции
# ---------------------------------------------------------------------------


class ReceivedTelemetry(_Model):
    """Последняя полученная телеметрия при потере связи: снимок на момент потери."""

    snapshot: FlightSnapshot
    received_at: datetime


class SimState(_Model):
    status: SimulationRunStatus
    speedup: int
    anchor_wall: datetime | None = None
    """Настенный момент якоря; задан только при ``running``."""
    anchor_model_s: float = 0.0
    model_time_s: float = 0.0
    """Модельное время, до которого состояние продвинуто."""
    link: LinkState = "online"
    link_changed_at: datetime | None = None
    lost_at_model_s: float | None = None
    last_received: ReceivedTelemetry | None = None
    last_seq: int = 0
    timeline_index: int = 0
    """Индекс следующего невыданного пункта шкалы событий."""
    hidden_seqs: list[int] = []
    """События текущего прохода, возникшие при потерянной связи и ещё не полученные."""
    run: int = 1
    """Номер прохода: растёт при повторном запуске."""
    source: ScheduleSource


@dataclass(frozen=True)
class NewEvent:
    """Новое событие журнала. ``visible = False`` — возникло при потерянной связи и пока не получено."""

    seq: int
    wall_time: datetime
    model_time_s: float
    type: SimEventType
    message: str
    payload: dict[str, Any] = field(default_factory=dict)
    visible: bool = True


class SimulationConflict(Exception):
    """Операция недопустима в текущем статусе симуляции. Сообщение — по-русски."""


CONTROL_TYPES: frozenset[str] = frozenset({
    "simulation_started", "simulation_paused", "simulation_resumed", "simulation_restarted", "simulation_stopped",
    "link_lost", "link_restored",
})
"""События управления и связи видимы всегда; события рейса при потерянной связи скрываются."""


def new_state(source: ScheduleSource, speedup: int) -> SimState:
    validate_source(source)
    return SimState(status="created", speedup=speedup, source=source)


def _copy(state: SimState) -> SimState:
    return state.model_copy(deep=True)


def model_time_at(state: SimState, now: datetime) -> float:
    """Модельное время на настенный момент ``now`` (не больше конца расписания и не меньше достигнутого)."""
    if state.status != "running" or state.anchor_wall is None:
        return state.model_time_s
    elapsed = max(0.0, (now - state.anchor_wall).total_seconds())
    t = state.anchor_model_s + elapsed * state.speedup
    return max(state.model_time_s, min(t, state.source.model_end_s))


def _wall_at(state: SimState, model_t: float, now: datetime) -> datetime:
    """Настенный момент, когда модельное время достигло ``model_t`` (при ``running``)."""
    if state.anchor_wall is None:
        return now
    wall = state.anchor_wall + timedelta(seconds=(model_t - state.anchor_model_s) / state.speedup)
    return min(max(wall, state.anchor_wall), now)


def _emit(state: SimState, now: datetime, etype: SimEventType, message: str, payload: dict[str, Any] | None = None,
          model_time_s: float | None = None, wall_time: datetime | None = None) -> NewEvent:
    """Добавить событие: присвоить номер, решить видимость (события рейса скрываются при потере связи)."""
    state.last_seq += 1
    visible = etype in CONTROL_TYPES or state.link == "online"
    if not visible:
        state.hidden_seqs.append(state.last_seq)
    return NewEvent(
        seq=state.last_seq,
        wall_time=wall_time or now,
        model_time_s=state.model_time_s if model_time_s is None else model_time_s,
        type=etype,
        message=message,
        payload=payload or {},
        visible=visible,
    )


def advance(state: SimState, now: datetime) -> tuple[SimState, list[NewEvent]]:
    """Продвинуть модельное время до ``now``: пройти границы фаз, породить события, обновить состояние.

    Вызывается в начале каждого запроса к симуляции. На паузе, до запуска, после завершения и остановки ничего
    не меняет. Связь на продвижение не влияет: при ``lost`` события рейса порождаются скрытыми.
    """
    if state.status != "running":
        return state, []
    state = _copy(state)
    target = model_time_at(state, now)
    items = timeline(state.source)
    events: list[NewEvent] = []
    while state.timeline_index < len(items) and items[state.timeline_index].model_time_s <= target + 1e-9:
        item = items[state.timeline_index]
        state.timeline_index += 1
        events.append(_emit(state, now, item.type, item.message, dict(item.payload), model_time_s=item.model_time_s,
                            wall_time=_wall_at(state, item.model_time_s, now)))
    state.model_time_s = target
    if target >= state.source.model_end_s:
        state.status = "completed"
        state.model_time_s = state.source.model_end_s
        state.anchor_model_s = state.model_time_s
        state.anchor_wall = None
    return state, events


def _speedup_text(speedup: int) -> str:
    return f"ускорение ×{speedup}"


def start(state: SimState, now: datetime, speedup: int | None = None) -> tuple[SimState, list[NewEvent]]:
    """Запуск созданной симуляции с модельного времени 0. Сразу выдаёт события момента 0."""
    if state.status != "created":
        raise SimulationConflict("Симуляция уже запускалась — используйте «Продолжить» или «Повторный запуск»")
    state = _copy(state)
    if speedup is not None:
        state.speedup = speedup
    state.status = "running"
    state.anchor_wall = now
    state.anchor_model_s = 0.0
    state.model_time_s = 0.0
    events = [_emit(state, now, "simulation_started",
                    f"Симуляция запущена, {_speedup_text(state.speedup)}. Это модель по расписанию расчёта, "
                    "не реальный полёт", {"speedup": state.speedup, "run": state.run})]
    state, more = advance(state, now)
    return state, events + more


def pause(state: SimState, now: datetime) -> tuple[SimState, list[NewEvent]]:
    if state.status != "running":
        raise SimulationConflict("Поставить на паузу можно только идущую симуляцию")
    state, events = advance(state, now)
    if state.status != "running":  # успела завершиться
        return state, events
    state = _copy(state)
    state.status = "paused"
    state.anchor_model_s = state.model_time_s
    state.anchor_wall = None
    events.append(_emit(state, now, "simulation_paused", "Пауза: модельное время остановлено", {}))
    return state, events


def resume(state: SimState, now: datetime, speedup: int | None = None) -> tuple[SimState, list[NewEvent]]:
    if state.status == "stopped":
        raise SimulationConflict("Симуляция остановлена после перезапуска сервера — используйте «Повторный запуск»")
    if state.status != "paused":
        raise SimulationConflict("Продолжить можно только симуляцию на паузе")
    state = _copy(state)
    if speedup is not None:
        state.speedup = speedup
    state.status = "running"
    state.anchor_wall = now
    state.anchor_model_s = state.model_time_s
    events = [_emit(state, now, "simulation_resumed", f"Симуляция продолжена, {_speedup_text(state.speedup)}",
                    {"speedup": state.speedup})]
    state, more = advance(state, now)
    return state, events + more


def restart(state: SimState, now: datetime, speedup: int | None = None) -> tuple[SimState, list[NewEvent]]:
    """Повторный запуск с модельного времени 0 из любого статуса. Журнал сохраняется.

    Связь в симуляции возвращается в норму; события прежнего прохода, не полученные из-за потери связи, остаются
    неполученными (не раскрываются и не передаются обработчику) — их число в ``payload.discarded_hidden_count``.
    """
    state, events = advance(state, now)
    state = _copy(state)
    if speedup is not None:
        state.speedup = speedup
    discarded = len(state.hidden_seqs)
    link_reset = state.link == "lost"
    state.hidden_seqs = []
    state.link = "online"
    state.lost_at_model_s = None
    state.last_received = None
    if link_reset:
        state.link_changed_at = now
    state.run += 1
    state.status = "running"
    state.anchor_wall = now
    state.anchor_model_s = 0.0
    state.model_time_s = 0.0
    state.timeline_index = 0
    message = f"Симуляция перезапущена с начала, {_speedup_text(state.speedup)}"
    if link_reset:
        message += "; связь в симуляции снова в норме"
    if discarded:
        message += f"; не получено событий прежнего прохода: {discarded}"
    events.append(_emit(state, now, "simulation_restarted", message, {
        "speedup": state.speedup, "run": state.run, "link_reset": link_reset, "discarded_hidden_count": discarded,
    }))
    state, more = advance(state, now)
    return state, events + more


def late_events_text(n: int) -> str:
    if n % 10 == 1 and n % 100 != 11:
        return f"получено {n} отложенное событие"
    if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14):
        return f"получено {n} отложенных события"
    return f"получено {n} отложенных событий"


def set_link(state: SimState, now: datetime, link: LinkState) -> tuple[SimState, list[NewEvent]]:
    """Имитация потери (``lost``) или восстановления (``online``) связи. Повтор текущего состояния ничего не меняет.

    При ``lost`` запоминается снимок телеметрии на момент потери. При ``online`` скрытые события текущего прохода
    раскрываются: их номера — в ``payload.revealed_seqs`` события ``link_restored`` (по возрастанию), число — в
    ``payload.late_count``.
    """
    state, events = advance(state, now)
    if state.link == link:
        return state, events
    state = _copy(state)
    if link == "lost":
        snap = display_snapshot(state)
        state.link = "lost"
        state.link_changed_at = now
        state.lost_at_model_s = state.model_time_s
        state.last_received = ReceivedTelemetry(snapshot=snap, received_at=now)
        events.append(_emit(state, now, "link_lost",
                            "Связь потеряна (имитация): показаны последние полученные данные", {}))
        return state, events
    revealed = sorted(state.hidden_seqs)
    state.hidden_seqs = []
    state.link = "online"
    state.link_changed_at = now
    state.lost_at_model_s = None
    state.last_received = None
    events.append(_emit(state, now, "link_restored", f"Связь восстановлена, {late_events_text(len(revealed))}",
                        {"late_count": len(revealed), "revealed_seqs": revealed}))
    return state, events


SERVER_RESTART_MESSAGE = "Сервер перезапущен, симуляция остановлена"


def stop_for_server_restart(state: SimState, now: datetime) -> tuple[SimState, list[NewEvent]]:
    """При старте сервера: ``running`` и ``paused`` → ``stopped``. Модельное время не продвигается — сервер
    не работал; журнал сохраняется. Другие статусы не меняются."""
    if state.status not in ("running", "paused"):
        return state, []
    state = _copy(state)
    state.status = "stopped"
    state.anchor_model_s = state.model_time_s
    state.anchor_wall = None
    return state, [_emit(state, now, "simulation_stopped", SERVER_RESTART_MESSAGE, {"reason": "server_restart"})]


# ---------------------------------------------------------------------------
# Отображение
# ---------------------------------------------------------------------------


def display_snapshot(state: SimState) -> FlightSnapshot:
    """Истинное состояние рейса с учётом статуса симуляции (до запуска — ``planned``, после остановки —
    ``stopped``)."""
    snap = snapshot_at(state.source, state.model_time_s)
    if state.status == "created":
        return snap.model_copy(update={
            "flight_status": "planned", "cycle_index": None, "phase": None, "phase_progress": None,
            "route_fraction": None, "position": _origin(state.source),
        })
    if state.status == "stopped":
        return snap.model_copy(update={"flight_status": "stopped"})
    return snap


def telemetry(state: SimState, now: datetime) -> Telemetry:
    """Последняя ПОЛУЧЕННАЯ телеметрия: при связи — текущая, при потере — снимок на момент потери (``stale``)."""
    if state.link == "lost" and state.last_received is not None:
        snap = state.last_received.snapshot
        received_at = state.last_received.received_at
        stale = True
    else:
        snap = display_snapshot(state)
        received_at = now
        stale = False
    return Telemetry(
        received_at=received_at,
        model_time_s=snap.model_time_s,
        age_s=max(0.0, (now - received_at).total_seconds()),
        stale=stale,
        position=snap.position,
        flight_status=snap.flight_status,
        cycle_index=snap.cycle_index,
        phase=snap.phase,
        phase_progress=snap.phase_progress,
        route_fraction=snap.route_fraction,
        forward_cargo=snap.forward_cargo,
        return_cargo=snap.return_cargo,
        forward_delivered_units=snap.forward_delivered_units,
        return_handed_over_kg=snap.return_handed_over_kg,
        forward_delivered_kg=snap.forward_delivered_kg,
    )


def planned_position(state: SimState) -> PlannedPosition | None:
    """Расчётное положение по плану на текущее модельное время — только при потере связи. Не телеметрия."""
    if state.link != "lost":
        return None
    snap = display_snapshot(state)
    return PlannedPosition(
        model_time_s=snap.model_time_s,
        position=snap.position,
        flight_status=snap.flight_status,
        cycle_index=snap.cycle_index,
        phase=snap.phase,
        route_fraction=snap.route_fraction,
    )
