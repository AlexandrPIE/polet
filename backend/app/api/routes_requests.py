"""Часы сценария и очередь заявок (ARCHITECTURE §15.2, §15.3, §12).

Перед чтением очереди и заявки идущие симуляции планов продвигаются до текущего момента
(``plan_simulation.advance_active_plans``): состояния заявок меняются по событиям симуляции (§15.7).
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.domain.models import (
    Clock,
    RequestCancel,
    RequestCreate,
    RequestPriority,
    RequestQueue,
    RequestRow,
    RequestState,
    RequestUpdate,
)
from app.services import clock as clock_service
from app.services import order_queue
from app.services import plan_simulation
from app.services import requests as requests_service

router = APIRouter(tags=["requests"])

RequestIdPath = Annotated[int, Path(ge=1, description="Номер заявки")]
OrderId = Annotated[str, Path(min_length=1, max_length=64)]


@router.get("/clock", responses=error_responses())
def get_clock(settings: SettingsDep) -> Clock:
    """Часы сценария: зафиксированный момент «сейчас» (+09:00). Симуляция их не двигает."""
    return clock_service.get_clock(settings)


@router.get("/requests", responses=error_responses(422))
def list_requests(
    settings: SettingsDep,
    reference: ReferenceDep,
    point_id: Annotated[
        str | None, Query(min_length=1, max_length=64, description="Точка: отправитель или получатель")
    ] = None,
    state: Annotated[
        list[RequestState] | None, Query(description="Повторяемый; по умолчанию — только открытые")
    ] = None,
    priority: Annotated[list[RequestPriority] | None, Query(description="Повторяемый; по умолчанию — все")] = None,
) -> RequestQueue:
    """Очередь: строки в порядке §15.3 (состояние, приоритет, срок, создание, номер), часы сценария
    и число показанных открытых заявок по точкам."""
    plan_simulation.advance_active_plans(settings)
    return requests_service.get_queue(settings, reference, point_id=point_id, states=state, priorities=priority)


@router.post("/requests", status_code=status.HTTP_201_CREATED, responses=error_responses(422))
def create_request(settings: SettingsDep, reference: ReferenceDep, body: RequestCreate) -> RequestRow:
    """Создать открытую заявку. ``created_at`` — по часам сценария. Уже просроченная заявка регистрируется
    и сразу получает отрицательный ``deadline_delta_s``."""
    return requests_service.create_request(settings, reference, body)


@router.get("/requests/{request_id}", responses=error_responses(404, 422))
def get_request(settings: SettingsDep, request_id: RequestIdPath) -> RequestRow:
    """Заявка с отметкой срока по часам сценария."""
    plan_simulation.advance_active_plans(settings)
    return requests_service.get_request(settings, request_id)


@router.patch("/requests/{request_id}", responses=error_responses(404, 409, 422))
def update_request(
    settings: SettingsDep, reference: ReferenceDep, request_id: RequestIdPath, body: RequestUpdate
) -> RequestRow:
    """Изменить открытую заявку. 409 ``version_conflict`` — версия устарела; 409 ``request_unavailable`` —
    заявка не открыта (для назначенной — с номером плана)."""
    return requests_service.update_request(settings, reference, request_id, body)


@router.post("/requests/{request_id}/cancel", responses=error_responses(404, 409, 422))
def cancel_request(settings: SettingsDep, request_id: RequestIdPath, body: RequestCancel) -> RequestRow:
    """Отменить открытую заявку; запись сохраняется со состоянием «Отменена»."""
    return requests_service.cancel_request(settings, request_id, body)


@router.post(
    "/orders/{order_id}/requests",
    status_code=status.HTTP_201_CREATED,
    responses={
        **error_responses(404, 409, 422),
        201: {"description": "Заявки созданы из грузов расчёта"},
        200: {"model": list[RequestRow], "description": "Повторная отправка: уже созданные заявки"},
    },
)
def send_order_to_queue(
    order_id: OrderId, response: Response, settings: SettingsDep, reference: ReferenceDep
) -> list[RequestRow]:
    """Отправить грузы рассчитанного расчёта в очередь (P1, §15.10): прямая заявка и, если есть обратный груз,
    связанная обратная. Повтор возвращает уже созданные заявки (200). Черновик без расчёта — 409."""
    rows, created = order_queue.send_order_to_queue(settings, reference, order_id)
    if not created:
        response.status_code = status.HTTP_200_OK
    return rows
