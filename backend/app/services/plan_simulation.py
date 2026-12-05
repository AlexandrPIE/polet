"""Симуляция плана рейса и состояния заявок (ARCHITECTURE §10, §15.7).

- ``create_plan_simulation`` — ``POST /plans/{id}/simulation``: симуляция из снимка плана (выбранный вариант,
  транспорт плана, ``start_at`` плана). На план — одна симуляция: если она уже есть, возвращается она (200),
  ускорение из тела не применяется. Создать новую можно только для плана в ``confirmed``.
- ``apply_event`` — обработчик видимых событий (``services.simulations.register_hooks("plan", …)``). Вызывается
  в транзакции операции с симуляцией ровно один раз на событие, когда оно становится видимым: при потере связи —
  после восстановления, по возрастанию ``seq``. Таблица §15.7:

  | Событие                                                  | Что меняется                                   |
  |----------------------------------------------------------|------------------------------------------------|
  | ``simulation_started``                                   | план ``confirmed → in_progress``               |
  | ``phase_started`` и ``payload.first_forward_outbound``   | прямая заявка ``assigned → in_transit``        |
  | ``forward_delivered`` и ``payload.last_forward_cycle``   | прямая заявка ``in_transit → delivered``       |
  | ``return_loaded`` и ``payload.first_return_load``        | обратная заявка ``assigned → in_transit``      |
  | ``return_handed_over`` и ``payload.last_return_handover``| обратная заявка ``in_transit → delivered``     |
  | ``flight_completed``                                     | план ``in_progress → completed``               |
  | ``simulation_restarted``                                 | заявки плана → ``assigned``, план → ``in_progress`` |
  | ``simulation_stopped`` (перезапуск сервера)              | ничего не откатывается                         |

  Переходы условные (``UPDATE … WHERE state = …``): версия заявки растёт только при фактической смене состояния.
- ``advance_active_plans`` — продвинуть идущие симуляции планов до текущего момента. Вызывается перед чтением
  очереди и планов, чтобы состояния заявок и планов обновлялись и без открытого мониторинга.
"""

from collections.abc import Iterable
from datetime import datetime
import sqlite3

from app.api.errors import conflict
from app.config import Settings
from app.domain import simulation as sim
from app.domain.models import (
    CargoDirection,
    PlanStatus,
    Reference,
    RequestState,
    SimEvent,
    SimulationRequestState,
    SimulationView,
)
from app.services import clock as clock_service
from app.services import plans as plans_service
from app.services import simulations as sims
from app.storage import plans_repo, requests_repo
from app.storage import simulations_repo as sim_repo
from app.storage.db import connection
from app.storage.simulations_repo import SimulationRecord

DIRECTIONS: tuple[CargoDirection, ...] = ("forward", "return")

# ---------------------------------------------------------------------------
# Создание
# ---------------------------------------------------------------------------


def create_plan_simulation(
    settings: Settings, reference: Reference, plan_id: int, speedup: int, now: datetime | None = None
) -> tuple[SimulationView, bool]:
    """Создать симуляцию плана (статус ``created``) или вернуть уже созданную.

    Возвращает представление и признак «создана сейчас». 404 — плана нет; 409 — план отменён или уже не
    в ``confirmed`` без симуляции; 409 — транспорт выбранного варианта не проходит проверку или нет линии маршрута.
    """
    moment = now if now is not None else sims.utc_now()
    with sims.transaction(settings) as conn:
        detail = plans_service.load_detail(conn, plan_id)
        existing = sim_repo.get_simulation_by_plan(conn, plan_id)
        if existing is not None:
            record = sims.advance_simulation(conn, existing, moment)
            return sims.build_view(conn, record, moment), False
        if detail.status == "cancelled":
            raise conflict(f"План № {plan_id} отменён — симуляция недоступна")
        if detail.status != "confirmed":
            raise conflict(f"План № {plan_id} уже не в статусе «Подтверждён» — новую симуляцию создать нельзя")
        variant = plans_service.chosen_variant(detail.preview, detail.chosen)
        try:
            source = sim.source_from_result(variant.result, detail.mode, reference.comm_zones, start_at=detail.start_at)
        except sim.SourceUnavailable as exc:
            raise conflict(str(exc)) from exc
        record = sims.create_from_source(conn, source, speedup=speedup, now=moment, plan_id=plan_id)
        return sims.build_view(conn, record, moment), True


# ---------------------------------------------------------------------------
# Переходы по видимым событиям (§15.7)
# ---------------------------------------------------------------------------


def _move_request(
    conn: sqlite3.Connection,
    links: dict[CargoDirection, int],
    direction: CargoDirection,
    from_states: Iterable[RequestState],
    to_state: RequestState,
    wall: datetime,
) -> None:
    request_id = links.get(direction)
    if request_id is None:
        return
    for from_state in from_states:
        if requests_repo.set_state(conn, request_id, from_state=from_state, to_state=to_state, updated_at=wall):
            return


def _move_plan(
    conn: sqlite3.Connection, plan_id: int, from_states: Iterable[PlanStatus], to_status: PlanStatus, wall: datetime
) -> None:
    for from_status in from_states:
        if plans_repo.set_status(conn, plan_id, from_status=from_status, to_status=to_status, updated_at=wall):
            return


def apply_event(conn: sqlite3.Connection, record: SimulationRecord, event: SimEvent) -> None:
    """Применить видимое событие симуляции плана к заявкам и плану (таблица в описании модуля)."""
    plan_id = record.plan_id
    if plan_id is None:
        return
    payload = event.payload
    wall = clock_service.wall_now()
    match event.type:
        case "simulation_started":
            _move_plan(conn, plan_id, ("confirmed",), "in_progress", wall)
        case "phase_started" if payload.get("first_forward_outbound"):
            _move_request(conn, plans_repo.links(conn, plan_id), "forward", ("assigned",), "in_transit", wall)
        case "forward_delivered" if payload.get("last_forward_cycle"):
            _move_request(conn, plans_repo.links(conn, plan_id), "forward", ("in_transit",), "delivered", wall)
        case "return_loaded" if payload.get("first_return_load"):
            _move_request(conn, plans_repo.links(conn, plan_id), "return", ("assigned",), "in_transit", wall)
        case "return_handed_over" if payload.get("last_return_handover"):
            _move_request(conn, plans_repo.links(conn, plan_id), "return", ("in_transit",), "delivered", wall)
        case "flight_completed":
            _move_plan(conn, plan_id, ("in_progress",), "completed", wall)
        case "simulation_restarted":
            # Рейс проигрывается заново: заявки снова «Назначена», план снова выполняется (§15.7).
            links = plans_repo.links(conn, plan_id)
            for direction in DIRECTIONS:
                _move_request(conn, links, direction, ("in_transit", "delivered"), "assigned", wall)
            _move_plan(conn, plan_id, ("confirmed", "completed"), "in_progress", wall)
        case _:
            # simulation_stopped (в т. ч. перезапуск сервера), пауза, связь и прочие события ничего не откатывают.
            return


def requests_for_view(conn: sqlite3.Connection, record: SimulationRecord) -> list[SimulationRequestState]:
    """Заявки плана с текущими состояниями: сначала прямая, затем обратная (если есть)."""
    if record.plan_id is None:
        return []
    links = plans_repo.links(conn, record.plan_id)
    out: list[SimulationRequestState] = []
    for direction in DIRECTIONS:
        request_id = links.get(direction)
        if request_id is None:
            continue
        request = requests_repo.get(conn, request_id)
        if request is not None:
            out.append(SimulationRequestState(id=request.id, direction=direction, state=request.state))
    return out


HOOKS = sims.SimulationHooks(on_visible=apply_event, requests_view=requests_for_view)


def register() -> None:
    """Подключить переходы §15.7 ко всем операциям с симуляциями планов."""
    sims.register_hooks("plan", HOOKS)


register()


# ---------------------------------------------------------------------------
# Продвижение при чтении очереди и планов
# ---------------------------------------------------------------------------


def advance_active_plans(settings: Settings, now: datetime | None = None) -> int:
    """Продвинуть идущие симуляции планов до ``now`` (события и переходы §15.7). Вернуть число продвинутых.

    Без идущих симуляций планов запись в БД не начинается.
    """
    with connection(settings.db_path) as conn:
        ids = sim_repo.list_plan_ids_by_status(conn, ("running",))
    if not ids:
        return 0
    moment = now if now is not None else sims.utc_now()
    advanced = 0
    with sims.transaction(settings) as conn:
        for sim_id in ids:
            record = sim_repo.get_simulation(conn, sim_id)
            if record is None or record.status != "running":
                continue
            sims.advance_simulation(conn, record, moment)
            advanced += 1
    return advanced
