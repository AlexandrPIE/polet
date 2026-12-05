"""Записи истории рейсов для аналитики (ARCHITECTURE §16.1). Чистые функции, без ввода-вывода.

Два источника, одна запись ``FlightRecord``:

- **рейс плана** (``plan_record``) — подтверждённый план дроном, симуляция которого запущена. Факты берутся из
  видимых событий симуляции текущего прохода (после последнего повторного запуска): передача прямого груза,
  передача обратного груза на базе, завершение рейса. Пока связь потеряна, оператор о событиях не знает —
  как и в мониторинге (§10, §15.7);
- **демо-архив** (``archive_record``) — синтетический рейс: расписание из того же ядра расчёта, события — из той же
  шкалы событий симуляции (``simulation.timeline``), поверх неё — сценарий отклонений (задержка вылета, прерывание
  рейса, несданный обратный груз, потеря и восстановление связи). События позже часов сценария не включаются.

Момент события рейса — ``старт рейса + модельное время``, как в симуляции плана.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from app.domain import planning
from app.domain import simulation as sim
from app.domain.models import (
    CalculationResult,
    CarComparison,
    FlightCargoRecord,
    FlightEvent,
    FlightEventType,
    FlightLink,
    FlightOutcome,
    FlightRecord,
    LineString,
    Request,
    SimulationRunStatus,
)

# ---------------------------------------------------------------------------
# Общее
# ---------------------------------------------------------------------------


def car_comparison(result: CalculationResult) -> CarComparison:
    """Снимок модельного сравнения дрона с автомобилем из одного результата ядра (одинаковые заявка и условия)."""
    drone = result.vehicles.drone
    car = result.vehicles.car
    reasons = [f.message for f in car.findings if f.severity in ("fail", "insufficient")]
    return CarComparison(
        drone_status=drone.status,
        car_status=car.status,
        car_reasons=reasons,
        drone_planned_delivery_s=drone.last_forward_delivery_s,
        drone_cost_rub=drone.cost_total_rub,
        car_delivery_s=car.last_forward_delivery_s,
        car_cost_rub=car.cost_total_rub,
        car_downtime_loss_rub=car.downtime.loss_rub if car.downtime is not None else None,
        car_total_with_downtime_rub=car.total_with_downtime_rub,
        downtime_applies=result.resolved.downtime_applies,
        downtime_rate_rub_per_min=result.resolved.downtime_rate_rub_per_min,
    )


def _at(start_at: datetime, t: float) -> datetime:
    """Старт рейса + модельные секунды, с точностью до секунды (как моменты плана, ``planning.at``)."""
    return planning.at(start_at, t)


def drone_line(result: CalculationResult) -> LineString:
    """Линия маршрута дрона, по которой посчитан рейс (обход зон без связи, если выбран)."""
    return result.resolved.drone_air_route.geometry


# ---------------------------------------------------------------------------
# Рейс плана
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PlanEvent:
    """Видимое событие симуляции плана (то, что получил оператор)."""

    seq: int
    model_time_s: float
    type: str
    message: str
    payload: dict[str, Any]
    late: bool


@dataclass(frozen=True)
class PlanLinkState:
    lost: bool
    last_position: tuple[float, float] | None
    last_model_time_s: float | None


def planned_parts(result: CalculationResult, direction: str) -> int:
    """Сколько частей груза направления в расписании дрона (делимый груз делится по весу, §7.2)."""
    cycles = result.vehicles.drone.cycles
    return sum(c.forward_units if direction == "forward" else c.return_units for c in cycles)


def delivered_share(units: int, parts_delivered: int, parts_planned: int) -> int:
    """Доставленные ``units`` по доле доставленных частей расписания: все части — все места, иначе вниз."""
    if parts_planned <= 0 or parts_delivered <= 0:
        return 0
    if parts_delivered >= parts_planned:
        return units
    return units * parts_delivered // parts_planned


def _request_cargo(
    request: Request, direction: str, planned_delivery_at: datetime | None, units_delivered: int,
    delivered_at: datetime | None, parts: int,
) -> FlightCargoRecord:
    """Груз заявки в рейсе плана. Заявка едет одним планом целиком, поэтому «места» записи — части расписания
    (делимый груз — равные части по весу): доля доставленного веса = доставлено частей / всего частей."""
    return FlightCargoRecord(
        request_ref=f"№ {request.id}",
        request_id=request.id,
        direction=direction,  # type: ignore[arg-type]
        name=request.cargo.name,
        kind=request.cargo.kind,
        priority=request.priority,
        recipient_unit=request.recipient_unit,
        order_units=parts,
        order_weight_kg=request.cargo.weight_kg,
        deadline_at=request.deadline_at,
        causes_downtime=request.causes_downtime,
        downtime_rate_rub_per_min=request.downtime_rate_rub_per_min,
        units_planned=parts,
        weight_planned_kg=request.cargo.weight_kg,
        planned_delivery_at=planned_delivery_at,
        units_delivered=units_delivered,
        delivered_at=delivered_at,
    )


def current_run(events: Sequence[PlanEvent]) -> list[PlanEvent]:
    """События текущего прохода: после последнего ``simulation_restarted`` (повторный запуск проигрывает рейс заново)."""
    last = max((i for i, e in enumerate(events) if e.type == "simulation_restarted"), default=-1)
    return list(events[last + 1:])


def plan_record(
    *,
    plan_id: int,
    vehicle_id: str,
    start_at: datetime,
    result: CalculationResult,
    planned_forward_at: datetime | None,
    planned_return_at: datetime | None,
    planned_end_at: datetime | None,
    forward: Request,
    return_request: Request | None,
    simulation_status: SimulationRunStatus,
    events: Sequence[PlanEvent],
    link: PlanLinkState,
) -> FlightRecord:
    """Запись рейса плана по видимым событиям его симуляции."""
    run = current_run(events)
    fwd_units = 0
    fwd_at: datetime | None = None
    ret_units = 0
    ret_at: datetime | None = None
    ended_at: datetime | None = None
    for e in run:
        if e.type == "forward_delivered":
            fwd_units += int(e.payload.get("units", 0))
            fwd_at = _at(start_at, e.model_time_s)
        elif e.type == "return_handed_over":
            ret_units += int(e.payload.get("units", 0))
            ret_at = _at(start_at, e.model_time_s)
        elif e.type == "flight_completed":
            ended_at = _at(start_at, e.model_time_s)
    fwd_parts = max(1, planned_parts(result, "forward"))
    cargo = [_request_cargo(forward, "forward", planned_forward_at, fwd_units, fwd_at, fwd_parts)]
    if return_request is not None:
        ret_parts = max(1, planned_parts(result, "return"))
        cargo.append(_request_cargo(return_request, "return", planned_return_at, ret_units, ret_at, ret_parts))
    flight_events = [
        FlightEvent(
            seq=i, at=_at(start_at, e.model_time_s), type=e.type,  # type: ignore[arg-type]
            message=e.message, late=e.late, position=None,
        )
        for i, e in enumerate(events, start=1)
    ]
    lost_count = sum(1 for e in events if e.type == "link_lost")
    return FlightRecord(
        id=f"plan-{plan_id}",
        code=f"П-{plan_id}",
        source="plan_simulation",
        plan_id=plan_id,
        vehicle_id=vehicle_id,
        departure_at=start_at,
        origin_id=forward.origin_id,
        destination_id=forward.destination_id,
        cargo=cargo,
        planned_end_at=planned_end_at,
        ended_at=ended_at,
        ended_early=False,
        end_note=None,
        simulation_status=simulation_status,
        link=FlightLink(
            state="lost" if link.lost else "online",
            lost_count=lost_count,
            last_position=link.last_position if link.lost else None,
            last_update_at=(
                _at(start_at, link.last_model_time_s) if link.lost and link.last_model_time_s is not None else None
            ),
        ),
        events=flight_events,
        route_geometry=drone_line(result),
        car_comparison=car_comparison(result),
        stored_outcome=None,
    )


# ---------------------------------------------------------------------------
# Демо-архив
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ArchiveCargo:
    """Груз архивной заявки в рейсе (части заказа — ``units`` из ``order_units``)."""

    ref: str
    direction: str
    name: str
    kind: str
    priority: str
    recipient_unit: str | None
    order_units: int
    order_weight_kg: float
    units: int
    deadline_at: datetime
    causes_downtime: bool
    downtime_rate_rub_per_min: float | None

    @property
    def weight_kg(self) -> float:
        return self.order_weight_kg * self.units / self.order_units


@dataclass(frozen=True)
class ArchiveScript:
    """Отклонения рейса архива от расписания расчёта. Все минуты — от старта рейса."""

    hold_min: float | None = None
    hold_reason: str | None = None
    abort_fraction: float | None = None
    """Доля плеча туда, на которой рейс прерван; ``None`` — не прерывался."""
    abort_reason: str | None = None
    return_missing_reason: str | None = None
    """Обратный груз не передан на площадке: рейс идёт по расписанию порожнего возврата."""
    link_lost_min: float | None = None
    link_restored_min: float | None = None


@dataclass
class _Ev:
    t: float
    type: FlightEventType
    message: str
    late: bool = False
    position: tuple[float, float] | None = None
    payload: dict[str, Any] | None = None


def _first_outbound_s(source: sim.ScheduleSource) -> float:
    return next(p.start_s for c in source.cycles for p in c.phases if p.kind == "outbound")


def _outbound_duration_s(source: sim.ScheduleSource) -> float:
    return next(p.end_s - p.start_s for c in source.cycles for p in c.phases if p.kind == "outbound")


def archive_record(
    *,
    record_id: str,
    code: str,
    vehicle_id: str,
    start_at: datetime,
    clock: datetime,
    origin_id: str,
    destination_id: str,
    cargo: Sequence[ArchiveCargo],
    planned: CalculationResult,
    actual: sim.ScheduleSource,
    script: ArchiveScript,
    expected_outcome: FlightOutcome,
) -> FlightRecord:
    """Запись архива: факты из шкалы событий ``actual`` и сценария отклонений, обрезанные по часам сценария.

    ``planned`` — результат ядра для полного рейса (плановое время, линия, сравнение с автомобилем); ``actual`` —
    расписание, по которому рейс шёл на самом деле (у несданного обратного груза — порожний возврат).
    """
    items = sim.timeline(actual)
    t_out = _first_outbound_s(actual)
    hold_s = (script.hold_min or 0.0) * 60.0

    def schedule_t(t: float) -> float:
        """Момент расписания для фактического момента (до задержки — тот же, после — сдвинутый назад)."""
        if hold_s and t >= t_out + hold_s:
            return t - hold_s
        return min(t, t_out) if hold_s and t >= t_out else t

    evs: list[_Ev] = []
    for item in items:
        t = item.model_time_s + (hold_s if hold_s and item.model_time_s >= t_out else 0.0)
        evs.append(_Ev(t, item.type, item.message, payload=item.payload))
    if hold_s:
        evs.append(_Ev(t_out, "departure_delayed",
                       f"Вылет задержан на {round(script.hold_min or 0)} мин: {script.hold_reason or 'причина не указана'}"))

    ended_early = False
    end_note: str | None = None
    if script.abort_fraction is not None:
        dur = _outbound_duration_s(actual)
        t_abort = t_out + hold_s + script.abort_fraction * dur
        position = sim.snapshot_at(actual, schedule_t(t_abort)).position
        evs = [e for e in evs if e.t < t_abort]
        reason = script.abort_reason or "причина не указана"
        evs.append(_Ev(t_abort, "flight_aborted", f"Рейс прерван: {reason}. Возврат на базу с грузом",
                       position=position))
        evs.append(_Ev(t_abort + script.abort_fraction * dur, "returned_to_base",
                       "Дрон вернулся на базу досрочно; груз не передан получателю"))
        ended_early = True
        end_note = f"Рейс прерван: {reason}"
    if script.return_missing_reason is not None:
        unload_end = next(e.t for e in evs if e.type == "forward_delivered")
        evs.append(_Ev(unload_end, "return_not_loaded",
                       f"Обратный груз не передан на площадке: {script.return_missing_reason}. Возврат порожним"))
        end_note = f"Обратный груз не забран: {script.return_missing_reason}"

    # Связь: события между потерей и восстановлением получены с опозданием.
    if script.link_lost_min is not None:
        t_lost = script.link_lost_min * 60.0
        t_rest = script.link_restored_min * 60.0 if script.link_restored_min is not None else None
        lost_pos = sim.snapshot_at(actual, schedule_t(t_lost)).position
        horizon_s = (clock - start_at).total_seconds()
        if t_rest is not None and t_rest > horizon_s:
            t_rest = None  # к часам сценария связь ещё не восстановлена
        if t_rest is None:
            # Связь не восстановлена: события после потери оператор ещё не получил — в истории их нет (§10).
            evs = [e for e in evs if e.t <= t_lost]
        hidden = 0
        for e in evs:
            if e.t > t_lost and t_rest is not None and e.t < t_rest:
                e.late = True
                hidden += 1
        evs.append(_Ev(t_lost, "link_lost", "Связь потеряна: показано последнее известное положение", position=lost_pos))
        if t_rest is not None:
            evs.append(_Ev(t_rest, "link_restored", f"Связь восстановлена, {sim.late_events_text(hidden)}"))

    # Часы сценария: то, что ещё не наступило, в историю не попадает.
    horizon = (clock - start_at).total_seconds()
    evs = [e for e in evs if e.t <= horizon + 1e-9]
    evs.sort(key=lambda e: e.t)  # стабильно: при равном времени — порядок хода рейса

    fwd_units = ret_units = 0
    fwd_at: datetime | None = None
    ret_at: datetime | None = None
    ended_at: datetime | None = None
    for e in evs:
        if e.type == "forward_delivered" and e.payload is not None:
            fwd_units += int(e.payload.get("units", 0))
            fwd_at = _at(start_at, e.t)
        elif e.type == "return_handed_over" and e.payload is not None:
            ret_units += int(e.payload.get("units", 0))
            ret_at = _at(start_at, e.t)
        elif e.type in ("flight_completed", "returned_to_base"):
            ended_at = _at(start_at, e.t)

    drone = planned.vehicles.drone
    records: list[FlightCargoRecord] = []
    for c in cargo:
        is_fwd = c.direction == "forward"
        planned_s = drone.last_forward_delivery_s if is_fwd else drone.return_delivered_s
        records.append(FlightCargoRecord(
            request_ref=c.ref,
            request_id=None,
            direction=c.direction,  # type: ignore[arg-type]
            name=c.name,
            kind=c.kind,  # type: ignore[arg-type]
            priority=c.priority,  # type: ignore[arg-type]
            recipient_unit=c.recipient_unit,
            order_units=c.order_units,
            order_weight_kg=c.order_weight_kg,
            deadline_at=c.deadline_at,
            causes_downtime=c.causes_downtime,
            downtime_rate_rub_per_min=c.downtime_rate_rub_per_min,
            units_planned=c.units,
            weight_planned_kg=c.weight_kg,
            planned_delivery_at=_at(start_at, planned_s) if planned_s is not None else None,
            units_delivered=delivered_share(
                c.units, fwd_units if is_fwd else ret_units, planned_parts(planned, c.direction)
            ),
            delivered_at=fwd_at if is_fwd else ret_at,
        ))

    lost_events = [e for e in evs if e.type == "link_lost"]
    restored_after_last_loss = bool(lost_events) and any(
        e.type == "link_restored" and e.t >= lost_events[-1].t for e in evs
    )
    lost_now = bool(lost_events) and not restored_after_last_loss
    link = FlightLink(
        state="lost" if lost_now else "online",
        lost_count=len(lost_events),
        last_position=lost_events[-1].position if lost_now else None,
        last_update_at=_at(start_at, lost_events[-1].t) if lost_now else None,
    )
    return FlightRecord(
        id=record_id,
        code=code,
        source="synthetic_archive",
        plan_id=None,
        vehicle_id=vehicle_id,
        departure_at=start_at,
        origin_id=origin_id,
        destination_id=destination_id,
        cargo=records,
        planned_end_at=_at(start_at, drone.completed_s) if drone.completed_s is not None else None,
        ended_at=ended_at,
        ended_early=ended_early,
        end_note=end_note,
        simulation_status=None,
        link=link,
        events=[
            FlightEvent(seq=i, at=_at(start_at, e.t), type=e.type, message=e.message, late=e.late, position=e.position)
            for i, e in enumerate(evs, start=1)
        ],
        route_geometry=drone_line(planned),
        car_comparison=car_comparison(planned),
        stored_outcome=expected_outcome,
    )
