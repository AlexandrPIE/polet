"""Заявки и сценарии (ARCHITECTURE §9, §12). Реализация — задача T1B."""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.api.errors import error_responses, not_implemented
from app.domain.models import (
    OrderCalculateRequest,
    OrderCreate,
    OrderDetail,
    OrderSummary,
    OrderUpdate,
    ScenarioDiff,
    ScenarioUpdate,
)

router = APIRouter(prefix="/orders", tags=["orders"])

OrderId = Annotated[str, Path(min_length=1, max_length=64)]
ScenarioId = Annotated[str, Path(min_length=1, max_length=64)]


@router.get("", responses=error_responses(501))
def list_orders() -> list[OrderSummary]:
    """Список заявок, новые изменения первыми: название, пункты, статус, время изменения,
    сводка последнего расчёта, последняя симуляция."""
    raise not_implemented("T1B")


@router.post("", status_code=status.HTTP_201_CREATED, responses=error_responses(422, 501))
def create_order(body: OrderCreate) -> OrderDetail:
    """Создать заявку с базовым сценарием. ``calculate = true`` — проверить, рассчитать и сохранить."""
    raise not_implemented("T1B")


@router.get("/{order_id}", responses=error_responses(404, 422, 501))
def get_order(order_id: OrderId) -> OrderDetail:
    """Заявка со сценариями и результатами."""
    raise not_implemented("T1B")


@router.put("/{order_id}", responses=error_responses(404, 422, 501))
def update_order(order_id: OrderId, body: OrderUpdate) -> OrderDetail:
    """Изменить название и черновик базового сценария (без пересчёта)."""
    raise not_implemented("T1B")


@router.delete(
    "/{order_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=error_responses(404, 409, 422, 501),
)
def delete_order(order_id: OrderId) -> None:
    """Удалить заявку со сценариями и симуляциями. Демо-заявку удалить нельзя — 409."""
    raise not_implemented("T1B")


@router.post("/{order_id}/calculate", responses=error_responses(404, 422, 501))
def calculate_order(order_id: OrderId, body: OrderCalculateRequest) -> OrderDetail:
    """Рассчитать и сохранить базовый сценарий (с новыми входами из ``body.inputs`` или из черновика)."""
    raise not_implemented("T1B")


@router.post(
    "/{order_id}/scenarios",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(404, 409, 422, 501),
)
def create_cautious_scenario(order_id: OrderId) -> OrderDetail:
    """Создать сценарий ``cautious`` из ``base``: копия входов + погода ``cautious``, расчёт и сохранение.

    409 — осторожный сценарий уже есть или базовый ещё не рассчитан.
    """
    raise not_implemented("T1B")


@router.get("/{order_id}/scenarios/diff", responses=error_responses(404, 422, 501))
def diff_scenarios(
    order_id: OrderId,
    a: Annotated[str, Query(min_length=1, max_length=64, description="id сценария A")],
    b: Annotated[str, Query(min_length=1, max_length=64, description="id сценария B")],
) -> ScenarioDiff:
    """Различающиеся входы двух сценариев (пути относительно ``CalcInputs``)."""
    raise not_implemented("T1B")


@router.put("/{order_id}/scenarios/{scenario_id}", responses=error_responses(404, 422, 501))
def update_scenario(order_id: OrderId, scenario_id: ScenarioId, body: ScenarioUpdate) -> OrderDetail:
    """Изменить входы сценария, пересчитать и сохранить."""
    raise not_implemented("T1B")
