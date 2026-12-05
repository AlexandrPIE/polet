"""Симуляции рейса (ARCHITECTURE §10, §12, §15.7).

Симуляция создаётся из источника расписания (``domain.simulation.ScheduleSource``) и привязывается либо к сценарию
расчёта (``order_id``, ``scenario_id``), либо к плану рейса (``plan_id``):

- ``create_order_simulation`` — сценарий расчёта: источник из результата дрона (не проходит проверку — 409);
- ``create_from_source(conn, source, plan_id=…)`` — общая функция создания в открытой транзакции; ей пользуется
  симуляция плана (источник — ``domain.simulation.source_from_result`` по снимку выбранного варианта).

Каждая операция — одна транзакция ``BEGIN IMMEDIATE``: прочитать состояние → ``advance`` до текущего момента →
операция → записать события и состояние → собрать ``SimulationView``. Фоновых потоков нет: модельное время
продвигается только в начале запросов. Текущее настенное время — ``utc_now()`` (тесты подменяют его или передают
``now`` явно).

**Видимые события.** Для каждого события в момент, когда оно становится видимым, вызывается необязательный
обработчик ``on_visible(conn, record, event)`` — в той же транзакции и в порядке возникновения:

- при связи ``online`` — сразу при возникновении;
- при потере связи событие рейса пишется скрытым; при восстановлении связи скрытые события раскрываются
  (``late = true``) и передаются обработчику по возрастанию ``seq``, затем — само событие ``link_restored``;
- события управления и связи (запуск, пауза, продолжение, повторный запуск, остановка, ``link_*``) видимы всегда.

Обработчик задаётся для вида симуляции (``register_hooks("plan", SimulationHooks(...))``) или явно параметром
``on_visible`` в ``advance_simulation``. Исключение в обработчике откатывает всю транзакцию.
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
import sqlite3
from typing import Literal
import uuid

from pydantic import ValidationError

from app.api.errors import conflict, not_found
from app.config import Settings
from app.domain import simulation as sim
from app.domain.models import (
    CalculationResult,
    LinkState,
    OrderDraft,
    Reference,
    SimEvent,
    SimulationClock,
    SimulationCreate,
    SimulationLink,
    SimulationRequestState,
    SimulationView,
)
from app.storage import repo
from app.storage import simulations_repo as sim_repo
from app.storage.db import connect
from app.storage.simulations_repo import EventRecord, SimulationRecord

SimulationKind = Literal["order", "plan"]
VisibleEventHandler = Callable[[sqlite3.Connection, SimulationRecord, SimEvent], None]
"""``(conn, record, event)``: событие только что стало видимым. Работает в транзакции операции, сам не коммитит."""
RequestsView = Callable[[sqlite3.Connection, SimulationRecord], list[SimulationRequestState]]
"""Заявки плана с текущими состояниями для ``SimulationView.requests``."""


@dataclass(frozen=True)
class SimulationHooks:
    on_visible: VisibleEventHandler | None = None
    requests_view: RequestsView | None = None


_HOOKS: dict[SimulationKind, SimulationHooks] = {}


def register_hooks(kind: SimulationKind, hooks: SimulationHooks) -> None:
    """Задать обработчики для вида симуляции (``plan`` — заявки и план по видимым событиям, §15.7)."""
    _HOOKS[kind] = hooks


def kind_of(record: SimulationRecord) -> SimulationKind:
    return "plan" if record.plan_id is not None else "order"


def hooks_for(record: SimulationRecord) -> SimulationHooks:
    return _HOOKS.get(kind_of(record), SimulationHooks())


def utc_now() -> datetime:
    return datetime.now(UTC)


def _now(now: datetime | None) -> datetime:
    return now if now is not None else utc_now()


@contextmanager
def transaction(settings: Settings) -> Iterator[sqlite3.Connection]:
    """``BEGIN IMMEDIATE``: параллельные запросы к симуляции (опрос раз в секунду и управление) не теряют записи."""
    conn = connect(settings.db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Состояние, журнал, обработчик видимых событий
# ---------------------------------------------------------------------------


def state_of(record: SimulationRecord) -> sim.SimState:
    return sim.SimState.model_validate(record.state)


def _sim_event(e: EventRecord) -> SimEvent:
    return SimEvent(
        seq=e.seq, wall_time=e.wall_time, model_time_s=e.model_time_s, type=e.type,  # type: ignore[arg-type]
        message=e.message, payload=e.payload, late=e.late,
    )


def _persist_events(
    conn: sqlite3.Connection,
    record: SimulationRecord,
    events: list[sim.NewEvent],
    on_visible: VisibleEventHandler | None,
) -> None:
    for ev in events:
        if ev.type == "link_restored":
            for revealed in sim_repo.reveal_events(conn, record.id, list(ev.payload.get("revealed_seqs", []))):
                if on_visible is not None:
                    on_visible(conn, record, _sim_event(revealed))
        sim_repo.insert_event(
            conn, record.id, seq=ev.seq, wall_time=ev.wall_time, model_time_s=ev.model_time_s, type=ev.type,
            message=ev.message, payload=ev.payload, visible=ev.visible,
        )
        if ev.visible and on_visible is not None:
            on_visible(conn, record, SimEvent(
                seq=ev.seq, wall_time=ev.wall_time, model_time_s=ev.model_time_s, type=ev.type,
                message=ev.message, payload=ev.payload, late=False,
            ))


def _commit_step(
    conn: sqlite3.Connection,
    record: SimulationRecord,
    before: sim.SimState,
    after: sim.SimState,
    events: list[sim.NewEvent],
    now: datetime,
    on_visible: VisibleEventHandler | None,
) -> SimulationRecord:
    """Записать события (с вызовом обработчика) и состояние, если что-то изменилось."""
    _persist_events(conn, record, events, on_visible)
    if after == before and not events:
        return record
    data = after.model_dump(mode="json")
    sim_repo.update_simulation(conn, record.id, status=after.status, speedup=after.speedup, state=data, now=now)
    return replace(record, status=after.status, speedup=after.speedup, state=data, updated_at=now)


Operation = Callable[[sim.SimState, datetime], tuple[sim.SimState, list[sim.NewEvent]]]


def _run(
    conn: sqlite3.Connection,
    record: SimulationRecord,
    now: datetime,
    operation: Operation | None,
    on_visible: VisibleEventHandler | None,
) -> SimulationRecord:
    before = state_of(record)
    state, events = sim.advance(before, now)
    if operation is not None:
        try:
            state, more = operation(state, now)
        except sim.SimulationConflict as exc:
            raise conflict(str(exc)) from exc
        events += more
    return _commit_step(conn, record, before, state, events, now, on_visible)


def require_simulation(conn: sqlite3.Connection, sim_id: str) -> SimulationRecord:
    record = sim_repo.get_simulation(conn, sim_id)
    if record is None:
        raise not_found(f"Симуляция {sim_id} не найдена")
    return record


def advance_simulation(
    conn: sqlite3.Connection,
    record: SimulationRecord,
    now: datetime | None = None,
    on_visible: VisibleEventHandler | None = None,
) -> SimulationRecord:
    """Продвинуть симуляцию до ``now`` в открытой транзакции. ``on_visible`` по умолчанию — из ``register_hooks``."""
    handler = on_visible if on_visible is not None else hooks_for(record).on_visible
    return _run(conn, record, _now(now), None, handler)


# ---------------------------------------------------------------------------
# Создание
# ---------------------------------------------------------------------------


def create_from_source(
    conn: sqlite3.Connection,
    source: sim.ScheduleSource,
    *,
    speedup: int,
    now: datetime | None = None,
    order_id: str | None = None,
    scenario_id: str | None = None,
    plan_id: int | None = None,
) -> SimulationRecord:
    """Создать симуляцию (статус ``created``) из источника расписания в открытой транзакции.

    Привязка — либо ``(order_id, scenario_id)``, либо ``plan_id`` (так требует схема БД). Событий при создании нет.
    """
    for_order = order_id is not None and scenario_id is not None and plan_id is None
    for_plan = plan_id is not None and order_id is None and scenario_id is None
    if not (for_order or for_plan):
        raise ValueError("Задайте либо order_id и scenario_id, либо plan_id")
    try:
        state = sim.new_state(source, speedup)
    except sim.SourceUnavailable as exc:
        raise conflict(str(exc)) from exc
    moment = _now(now)
    sim_id = str(uuid.uuid4())
    data = state.model_dump(mode="json")
    sim_repo.insert_simulation(
        conn, sim_id, order_id=order_id, scenario_id=scenario_id, plan_id=plan_id, status=state.status,
        speedup=state.speedup, state=data, now=moment,
    )
    record = sim_repo.get_simulation(conn, sim_id)
    assert record is not None
    return record


def _inputs_match(row: repo.ScenarioRow) -> bool:
    try:
        current = OrderDraft.model_validate(row.inputs or {}).model_dump(mode="json")
        computed = None if row.result_inputs is None else OrderDraft.model_validate(row.result_inputs).model_dump(mode="json")
    except ValidationError:
        return False
    return current == computed


def order_source(row: repo.ScenarioRow, reference: Reference) -> sim.ScheduleSource:
    """Источник расписания сценария расчёта — результат дрона. 409, если сценарий не рассчитан, изменён после
    расчёта или дрон не проходит проверку."""
    if row.result is None:
        raise conflict("Сценарий не рассчитан — симуляция недоступна. Сначала выполните расчёт")
    if not _inputs_match(row):
        raise conflict("Входы сценария изменены после расчёта — пересчитайте сценарий, чтобы запустить симуляцию")
    try:
        result = CalculationResult.model_validate(row.result)
    except ValidationError as exc:
        raise conflict("Сохранённый результат сценария не соответствует контракту — пересчитайте сценарий") from exc
    try:
        return sim.source_from_result(result, "drone", reference.comm_zones)
    except sim.SourceUnavailable as exc:
        raise conflict(str(exc)) from exc


def create_order_simulation(
    settings: Settings, reference: Reference, order_id: str, body: SimulationCreate, now: datetime | None = None
) -> SimulationView:
    """``POST /orders/{id}/simulation``: симуляция по расписанию дрона из сценария."""
    moment = _now(now)
    with transaction(settings) as conn:
        if repo.get_order(conn, order_id) is None:
            raise not_found(f"Расчёт {order_id} не найден")
        row = repo.get_scenario(conn, order_id, body.scenario_id)
        if row is None:
            raise not_found(f"Сценарий {body.scenario_id} не найден в расчёте")
        source = order_source(row, reference)
        record = create_from_source(
            conn, source, speedup=body.speedup, now=moment, order_id=order_id, scenario_id=row.id
        )
        return build_view(conn, record, moment)


# ---------------------------------------------------------------------------
# Отображение
# ---------------------------------------------------------------------------


def build_view(conn: sqlite3.Connection, record: SimulationRecord, now: datetime | None = None) -> SimulationView:
    """``SimulationView`` по записанному состоянию (без продвижения). События — только видимые, по ``seq``."""
    moment = _now(now)
    state = state_of(record)
    src = state.source
    hooks = hooks_for(record)
    requests = hooks.requests_view(conn, record) if hooks.requests_view is not None else []
    return SimulationView(
        id=record.id,
        order_id=record.order_id,
        scenario_id=record.scenario_id,
        plan_id=record.plan_id,
        mode=src.mode,
        vehicle_id=src.vehicle_id,
        status=state.status,
        clock=SimulationClock(
            model_time_s=state.model_time_s, model_end_s=src.model_end_s,
            speedup=state.speedup, server_time=moment,  # type: ignore[arg-type]
        ),
        link=SimulationLink(state=state.link, changed_at=state.link_changed_at, lost_at_model_s=state.lost_at_model_s),
        telemetry=sim.telemetry(state, moment),
        planned=sim.planned_position(state),
        air_route=src.air_route,
        route_geometry=src.line,
        start_at=src.start_at,
        cycles_count=len(src.cycles),
        requests=requests,
        events=[_sim_event(e) for e in sim_repo.list_events(conn, record.id)],
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


# ---------------------------------------------------------------------------
# Операции API
# ---------------------------------------------------------------------------


def _operate(settings: Settings, sim_id: str, operation: Operation | None, now: datetime | None) -> SimulationView:
    moment = _now(now)
    with transaction(settings) as conn:
        record = require_simulation(conn, sim_id)
        record = _run(conn, record, moment, operation, hooks_for(record).on_visible)
        return build_view(conn, record, moment)


def get_simulation(settings: Settings, sim_id: str, now: datetime | None = None) -> SimulationView:
    return _operate(settings, sim_id, None, now)


def start_simulation(settings: Settings, sim_id: str, speedup: int | None = None, now: datetime | None = None) -> SimulationView:
    return _operate(settings, sim_id, lambda s, t: sim.start(s, t, speedup), now)


def pause_simulation(settings: Settings, sim_id: str, now: datetime | None = None) -> SimulationView:
    return _operate(settings, sim_id, sim.pause, now)


def resume_simulation(settings: Settings, sim_id: str, speedup: int | None = None, now: datetime | None = None) -> SimulationView:
    return _operate(settings, sim_id, lambda s, t: sim.resume(s, t, speedup), now)


def restart_simulation(settings: Settings, sim_id: str, speedup: int | None = None, now: datetime | None = None) -> SimulationView:
    return _operate(settings, sim_id, lambda s, t: sim.restart(s, t, speedup), now)


def set_connection(settings: Settings, sim_id: str, link: LinkState, now: datetime | None = None) -> SimulationView:
    return _operate(settings, sim_id, lambda s, t: sim.set_link(s, t, link), now)


def stop_interrupted(settings: Settings, now: datetime | None = None) -> int:
    """При старте сервера: ``running`` и ``paused`` → ``stopped`` с событием «Сервер перезапущен, симуляция
    остановлена». Модельное время не продвигается, журнал сохраняется. Вернуть число остановленных."""
    moment = _now(now)
    stopped = 0
    with transaction(settings) as conn:
        for sim_id in sim_repo.list_ids_by_status(conn, ("running", "paused")):
            record = require_simulation(conn, sim_id)
            try:
                before = state_of(record)
            except ValidationError:
                # Состояние не читается (другая версия кода) — останавливаем без события, чтобы сервер стартовал.
                sim_repo.set_status(conn, sim_id, "stopped", moment)
                stopped += 1
                continue
            after, events = sim.stop_for_server_restart(before, moment)
            _commit_step(conn, record, before, after, events, moment, hooks_for(record).on_visible)
            stopped += 1
    return stopped
