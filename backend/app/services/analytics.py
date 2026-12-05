"""Аналитика полётов (ARCHITECTURE §16): демо-архив рейсов, сбор истории, отчёт за период.

- ``seed_archive`` — при старте: синтетические рейсы ``flight_archive.json`` от часов сценария, идемпотентно
  (``seed_key`` уникален). Расписание, линия маршрута и сравнение с автомобилем — из того же ядра расчёта
  (``engine.calculate``) с условиями плана по умолчанию; события — из шкалы событий симуляции;
- ``reseed_archive`` — сброс демо: архив создаётся заново от новых часов;
- ``history`` — архив + рейсы подтверждённых планов дроном с запущенной симуляцией (выводятся при чтении из
  ``plans``, ``simulations``, ``sim_events``: после обновления страницы результат тот же, пока симуляция не идёт);
- ``report`` / ``flight_detail`` — все блоки раздела по одному периоду ``(часы − days, часы]``.
"""

import json
import logging
import re
import sqlite3
from collections.abc import Sequence
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path

import httpx
from pydantic import Field, field_validator

from app.api.errors import field_error, not_found
from app.config import SCENARIO_TZ, Settings
from app.data.reference import SEED_DIR
from app.domain import analytics as an
from app.domain import flight_records as fr
from app.domain import simulation as sim
from app.domain.engine import calculate as engine_calculate
from app.domain.models import (
    AnalyticsPeriod,
    AnalyticsReport,
    CargoKind,
    FlightDetail,
    FlightOutcome,
    FlightRecord,
    LegCargo,
    Provenance,
    Reference,
    RequestPriority,
    ResolvedParams,
    StrictModel,
)
from app.services import clock as clock_service
from app.services import plans as plans_service
from app.services import resolve
from app.services import simulations as sims
from app.storage import flights_repo, plans_repo
from app.storage import simulations_repo as sim_repo
from app.storage.db import connection

log = logging.getLogger(__name__)

ARCHIVE_PATH = SEED_DIR / "flight_archive.json"
# Ядро привязано при импорте: архив — неизменяемый набор демо-данных, подмена ядра в тестах расчётов его не касается.
DEFAULT_DAYS = 30
ARCHIVE_PROVENANCE = Provenance(
    kind="synthetic", source_id="polet-model", note="Демо-архив рейсов: синтетическая заявка для аналитики"
)

# ---------------------------------------------------------------------------
# Сиды демо-архива
# ---------------------------------------------------------------------------

_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class ArchiveMoment(StrictModel):
    """Момент относительно часов сценария: ``day`` — сдвиг в сутках от даты часов, ``time`` — местное время."""

    day: int = Field(le=0, ge=-60)
    time: str

    @field_validator("time")
    @classmethod
    def _hhmm(cls, v: str) -> str:
        if not _HHMM.match(v):
            raise ValueError("Время в формате ЧЧ:ММ")
        return v

    def at(self, clock: datetime) -> datetime:
        hh, mm = (int(x) for x in self.time.split(":"))
        day = clock.astimezone(SCENARIO_TZ).date() + timedelta(days=self.day)
        return datetime.combine(day, time(hh, mm), tzinfo=SCENARIO_TZ)


class ArchiveCargoSeed(StrictModel):
    """Груз заявки архива в рейсе: ``units`` мест из ``order_units`` заказа. Срок — ``deadline`` (момент) или
    ``deadline_after_min`` (минуты от старта рейса)."""

    ref: str
    name: str
    kind: CargoKind
    priority: RequestPriority
    recipient_unit: str | None = None
    order_units: int = Field(ge=1)
    order_weight_kg: float = Field(gt=0)
    units: int = Field(ge=1)
    divisible: bool
    ready_after_min: float = Field(default=0, ge=0)
    deadline: ArchiveMoment | None = None
    deadline_after_min: float | None = Field(default=None, gt=0)
    causes_downtime: bool = False
    downtime_rate_rub_per_min: float | None = Field(default=None, ge=0)

    def deadline_at(self, start_at: datetime, clock: datetime) -> datetime:
        if self.deadline is not None:
            return self.deadline.at(clock)
        assert self.deadline_after_min is not None, "У груза архива нет срока"
        return start_at + timedelta(minutes=self.deadline_after_min)


class ArchiveScriptSeed(StrictModel):
    hold_min: float | None = Field(default=None, gt=0)
    hold_reason: str | None = None
    abort_fraction: float | None = Field(default=None, gt=0, lt=1)
    abort_reason: str | None = None
    return_missing_reason: str | None = None
    link_lost_min: float | None = Field(default=None, ge=0)
    link_restored_min: float | None = Field(default=None, ge=0)


class ArchiveFlightSeed(StrictModel):
    seed_key: str
    code: str
    departure: ArchiveMoment
    drone_id: str
    origin_id: str
    destination_id: str
    forward: ArchiveCargoSeed
    return_cargo: ArchiveCargoSeed | None = None
    script: ArchiveScriptSeed = ArchiveScriptSeed()
    expected_outcome: FlightOutcome


def load_archive_seeds(path: Path = ARCHIVE_PATH) -> list[ArchiveFlightSeed]:
    data = json.loads(path.read_text(encoding="utf-8"))
    seeds = [ArchiveFlightSeed.model_validate(item) for item in data]
    keys = [s.seed_key for s in seeds]
    codes = [s.code for s in seeds]
    if len(set(keys)) != len(keys) or len(set(codes)) != len(codes):
        raise ValueError("flight_archive.json: seed_key и code должны быть уникальны")
    return seeds


def _cargo(seed: ArchiveCargoSeed, direction: str, start_at: datetime, clock: datetime) -> fr.ArchiveCargo:
    return fr.ArchiveCargo(
        ref=seed.ref, direction=direction, name=seed.name, kind=seed.kind, priority=seed.priority,
        recipient_unit=seed.recipient_unit, order_units=seed.order_units, order_weight_kg=seed.order_weight_kg,
        units=seed.units, deadline_at=seed.deadline_at(start_at, clock), causes_downtime=seed.causes_downtime,
        downtime_rate_rub_per_min=seed.downtime_rate_rub_per_min,
    )


def _leg(cargo: fr.ArchiveCargo, seed: ArchiveCargoSeed, start_at: datetime) -> LegCargo:
    return LegCargo(
        request_id=None, name=cargo.name, units=cargo.units, weight_kg=cargo.weight_kg, divisible=seed.divisible,
        ready_s=seed.ready_after_min * 60.0, deadline_s=(cargo.deadline_at - start_at).total_seconds(),
    )


def build_archive_record(
    settings: Settings,
    reference: Reference,
    seed: ArchiveFlightSeed,
    clock: datetime,
    transport: httpx.BaseTransport | None = None,
) -> FlightRecord:
    """Запись архива: тот же расчёт, что у плана рейса с условиями по умолчанию, плюс сценарий отклонений."""
    start_at = seed.departure.at(clock)
    origin, destination = resolve.resolve_points(reference, seed.origin_id, seed.destination_id)
    air, road = resolve.routes_for(settings, reference, origin, destination, transport)
    scenario = plans_service.default_scenario(reference, origin, destination, air, drone_id=seed.drone_id)
    forward = _cargo(seed.forward, "forward", start_at, clock)
    ret = _cargo(seed.return_cargo, "return", start_at, clock) if seed.return_cargo is not None else None
    forward_leg = _leg(forward, seed.forward, start_at)
    return_leg = _leg(ret, seed.return_cargo, start_at) if ret is not None and seed.return_cargo is not None else None

    def make(return_cargo: LegCargo | None) -> ResolvedParams:
        return resolve.build_resolved(
            reference, origin=origin, destination=destination, scenario=scenario, forward=forward_leg,
            return_cargo=return_cargo, downtime_applies=forward.causes_downtime,
            downtime_rate_rub_per_min=forward.downtime_rate_rub_per_min, air_route=air, road_route=road,
            forward_provenance=ARCHIVE_PROVENANCE, return_provenance=ARCHIVE_PROVENANCE,
            downtime_provenance=ARCHIVE_PROVENANCE if forward.downtime_rate_rub_per_min is not None else None,
        )

    calculated_at = start_at.astimezone(UTC)
    planned = engine_calculate(make(return_leg), calculated_at)
    s = seed.script
    actual_result = engine_calculate(make(None), calculated_at) if s.return_missing_reason else planned
    actual = sim.source_from_result(actual_result, "drone", reference.comm_zones, start_at=start_at)
    return fr.archive_record(
        record_id=seed.seed_key,
        code=seed.code,
        vehicle_id=seed.drone_id,
        start_at=start_at,
        clock=clock,
        origin_id=seed.origin_id,
        destination_id=seed.destination_id,
        cargo=[forward] + ([ret] if ret is not None else []),
        planned=planned,
        actual=actual,
        script=fr.ArchiveScript(
            hold_min=s.hold_min, hold_reason=s.hold_reason, abort_fraction=s.abort_fraction,
            abort_reason=s.abort_reason, return_missing_reason=s.return_missing_reason,
            link_lost_min=s.link_lost_min, link_restored_min=s.link_restored_min,
        ),
        expected_outcome=seed.expected_outcome,
    )


def _insert_archive(
    conn: sqlite3.Connection,
    settings: Settings,
    reference: Reference,
    seeds: Sequence[ArchiveFlightSeed],
    clock: datetime,
    transport: httpx.BaseTransport | None,
) -> int:
    existing = flights_repo.seed_keys(conn)
    inserted = 0
    for seed in seeds:
        if seed.seed_key in existing:
            continue
        try:
            record = build_archive_record(settings, reference, seed, clock, transport)
        except Exception:  # архив — демонстрация: его ошибка не должна мешать старту приложения
            log.exception("Демо-архив: запись %s не создана", seed.code)
            continue
        outcome, _ = an.flight_outcome(record)
        if outcome != seed.expected_outcome:
            log.warning("Демо-архив %s: итог %s, ожидался %s", seed.code, outcome, seed.expected_outcome)
        inserted += flights_repo.insert_if_absent(conn, record, seed.seed_key)
    return inserted


def seed_archive(
    settings: Settings,
    reference: Reference,
    seeds: Sequence[ArchiveFlightSeed] | None = None,
    transport: httpx.BaseTransport | None = None,
) -> int:
    """Создать недостающие записи демо-архива от часов сценария. Повторный запуск дубликатов не создаёт."""
    seeds = load_archive_seeds() if seeds is None else seeds
    with connection(settings.db_path) as conn:
        clock = clock_service.read_clock(conn, settings.scenario_clock)
        return _insert_archive(conn, settings, reference, seeds, clock, transport)


def reseed_archive(
    settings: Settings, reference: Reference, transport: httpx.BaseTransport | None = None
) -> int:
    """Сброс демо (§15.11): демо-архив удаляется и создаётся заново от новых часов сценария."""
    seeds = load_archive_seeds()
    with connection(settings.db_path) as conn:
        flights_repo.delete_seeded(conn)
        clock = clock_service.read_clock(conn, settings.scenario_clock)
        return _insert_archive(conn, settings, reference, seeds, clock, transport)


# ---------------------------------------------------------------------------
# История рейсов
# ---------------------------------------------------------------------------


def _plan_records(conn: sqlite3.Connection) -> list[FlightRecord]:
    """Рейсы подтверждённых планов дроном, симуляция которых запущена (рейс отправлен)."""
    out: list[FlightRecord] = []
    for row in plans_repo.list_plans(conn, ("in_progress", "completed")):
        if row.mode != "drone":
            continue
        record = sim_repo.get_simulation_by_plan(conn, row.id)
        if record is None or record.status == "created":
            continue
        detail = plans_service.load_detail(conn, row.id)
        variant = plans_service.chosen_variant(detail.preview, detail.chosen)
        summary = variant.summary
        state = sims.state_of(record)
        received = state.last_received
        events = [
            fr.PlanEvent(seq=e.seq, model_time_s=e.model_time_s, type=e.type, message=e.message, payload=e.payload,
                         late=e.late)
            for e in sim_repo.list_events(conn, record.id, visible_only=True)
        ]
        out.append(fr.plan_record(
            plan_id=row.id,
            vehicle_id=detail.vehicle_id,
            start_at=detail.start_at,
            result=variant.result,
            planned_forward_at=summary.forward_delivered_at if summary is not None else None,
            planned_return_at=summary.return_delivered_at if summary is not None else None,
            planned_end_at=summary.vehicle_free_at if summary is not None else None,
            forward=detail.forward,
            return_request=detail.return_request if detail.chosen == "with_return" else None,
            simulation_status=state.status,
            events=events,
            link=fr.PlanLinkState(
                lost=state.link == "lost",
                last_position=received.snapshot.position if received is not None else None,
                last_model_time_s=received.snapshot.model_time_s if received is not None else None,
            ),
        ))
    return out


def history(settings: Settings) -> tuple[datetime, list[FlightRecord]]:
    """Часы сценария и все рейсы дронов: демо-архив и рейсы планов. Одно чтение БД."""
    with connection(settings.db_path) as conn:
        clock = clock_service.read_clock(conn, settings.scenario_clock)
        records = flights_repo.list_all(conn) + _plan_records(conn)
    return clock, records


def _names(reference: Reference) -> tuple[dict[str, str], dict[str, str]]:
    return {p.id: p.name for p in reference.points}, {v.id: v.name for v in reference.vehicles}


MAX_RANGE_DAYS = 366


def _period(
    clock: datetime, records: Sequence[FlightRecord], days: int, from_date: date | None, to_date: date | None
) -> AnalyticsPeriod:
    """Период отчёта: последние ``days`` суток или календарные даты ``from_date``…``to_date`` (+09:00)."""
    past = [r for r in records if r.departure_at <= clock]
    earliest = min((r.departure_at for r in past), default=None)
    earliest_date = earliest.astimezone(clock.tzinfo).date() if earliest else None
    clock_date = clock.date()
    if from_date is None and to_date is None:
        from_at, to_at = an.period_bounds(clock, days)
        return AnalyticsPeriod(
            kind="last_days",
            from_at=from_at,
            to_at=to_at,
            from_date=from_at.date(),
            to_date=to_at.date(),
            days=days,
            earliest_date=earliest_date,
            clock=clock_service.to_model(clock),
            note=(
                f"Последние {days} суток до часов сценария. Рейсы отбираются по дате отправления; "
                "все показатели, диаграммы и таблица — по одному набору рейсов"
            ),
        )
    if from_date is None or to_date is None:
        missing = "from" if from_date is None else "to"
        raise field_error(missing, "Укажите обе даты периода: начало и конец")
    if from_date > to_date:
        raise field_error("from", "Дата начала позже даты конца")
    if from_date > clock_date:
        raise field_error("from", "Дата начала позже часов сценария: за этот период рейсов ещё нет")
    if (to_date - from_date).days + 1 > MAX_RANGE_DAYS:
        raise field_error("from", f"Период не длиннее {MAX_RANGE_DAYS} дней")
    end_date = min(to_date, clock_date)
    from_at, to_at = an.date_bounds(clock, from_date, end_date)
    cut = " Конец периода — часы сценария: позже них рейсов нет." if to_at == clock else ""
    return AnalyticsPeriod(
        kind="dates",
        from_at=from_at,
        to_at=to_at,
        from_date=from_date,
        to_date=end_date,
        days=(end_date - from_date).days + 1,
        earliest_date=earliest_date,
        clock=clock_service.to_model(clock),
        note=(
            "Выбранные даты по местному времени (UTC+9). Рейсы отбираются по дате отправления; "
            f"все показатели, диаграммы и таблица — по одному набору рейсов.{cut}"
        ),
    )


def report(
    settings: Settings,
    reference: Reference,
    days: int = DEFAULT_DAYS,
    from_date: date | None = None,
    to_date: date | None = None,
) -> AnalyticsReport:
    """Все блоки раздела по одному периоду: показатели, диаграммы, эффект и таблица считаются из одного набора."""
    clock, records = history(settings)
    period_model = _period(clock, records, days, from_date, to_date)
    from_at, to_at = period_model.from_at, period_model.to_at
    past = [r for r in records if r.departure_at <= clock]
    period = an.newest_first(r for r in past if an.in_period(r, from_at, to_at))
    orders = an.orders_from([r for r in past if r.departure_at <= to_at])
    ids = {r.id for r in period}
    points, vehicles = _names(reference)
    return AnalyticsReport(
        period=period_model,
        summary=an.summary(period, orders),
        outcome_chart=an.outcome_chart(period),
        cargo_chart=an.cargo_chart(orders, ids),
        effect=an.emergency_effect(period, orders),
        flights=[an.to_row(r, points, vehicles) for r in period],
        later_flights_count=len(records) - len(past),
    )


def flight_detail(settings: Settings, reference: Reference, flight_id: str) -> FlightDetail:
    clock, records = history(settings)
    record = next((r for r in records if r.id == flight_id), None)
    if record is None:
        raise not_found(f"Рейс {flight_id} не найден")
    orders = an.orders_from([r for r in records if r.departure_at <= clock])
    points, vehicles = _names(reference)
    return an.to_detail(record, points, vehicles, an.record_effects(record, orders if record.departure_at <= clock else None))
