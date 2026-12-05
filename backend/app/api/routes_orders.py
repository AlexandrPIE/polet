"""Расчёты (``Order``) и сценарии (ARCHITECTURE §9, §12). Логика — ``services/orders.py``."""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.api.routes_routes import OsrmTransportDep
from app.domain.models import (
    OrderCalculateRequest,
    OrderCreate,
    OrderDetail,
    OrderSummary,
    OrderUpdate,
    ScenarioDiff,
    ScenarioUpdate,
)
from app.services import orders as service

router = APIRouter(prefix="/orders", tags=["orders"])

OrderId = Annotated[str, Path(min_length=1, max_length=64)]
ScenarioId = Annotated[str, Path(min_length=1, max_length=64)]


@router.get("", responses=error_responses())
def list_orders(settings: SettingsDep, reference: ReferenceDep, transport: OsrmTransportDep) -> list[OrderSummary]:
    """Список расчётов, новые изменения первыми: название, пункты, статус, время изменения,
    сводка последнего расчёта, последняя симуляция."""
    return service.list_orders(settings, reference, transport)


@router.post("", status_code=status.HTTP_201_CREATED, responses=error_responses(422))
def create_order(
    body: OrderCreate, settings: SettingsDep, reference: ReferenceDep, transport: OsrmTransportDep
) -> OrderDetail:
    """Создать расчёт с базовым сценарием. ``calculate = true`` — проверить, рассчитать и сохранить."""
    return service.create_order(settings, reference, body, transport)


@router.get("/{order_id}", responses=error_responses(404, 422))
def get_order(
    order_id: OrderId, settings: SettingsDep, reference: ReferenceDep, transport: OsrmTransportDep
) -> OrderDetail:
    """Расчёт со сценариями и результатами."""
    return service.get_order(settings, reference, order_id, transport)


@router.put("/{order_id}", responses=error_responses(404, 422))
def update_order(order_id: OrderId, body: OrderUpdate, settings: SettingsDep, reference: ReferenceDep) -> OrderDetail:
    """Изменить название и черновик базового сценария (без пересчёта)."""
    return service.update_order(settings, reference, order_id, body)


@router.delete(
    "/{order_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=error_responses(404, 409, 422),
)
def delete_order(order_id: OrderId, settings: SettingsDep) -> None:
    """Удалить расчёт со сценариями и симуляциями. Демо-расчёт удалить нельзя — 409."""
    service.delete_order(settings, order_id)


@router.post("/{order_id}/calculate", responses=error_responses(404, 422))
def calculate_order(
    order_id: OrderId,
    body: OrderCalculateRequest,
    settings: SettingsDep,
    reference: ReferenceDep,
    transport: OsrmTransportDep,
) -> OrderDetail:
    """Рассчитать и сохранить базовый сценарий (с новыми входами из ``body.inputs`` или из черновика)."""
    return service.calculate_order(settings, reference, order_id, body.inputs, transport)


@router.post("/{order_id}/confirm", responses=error_responses(404, 409, 422))
def confirm_order(order_id: OrderId, settings: SettingsDep) -> OrderDetail:
    """Подтвердить расчёт — записать в журнал. Нужен актуальный результат базового сценария, иначе 409.
    Пересчёт с другими входами снимает подтверждение."""
    return service.confirm_order(settings, order_id)


@router.post(
    "/{order_id}/scenarios",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(404, 409, 422),
)
def create_cautious_scenario(
    order_id: OrderId, settings: SettingsDep, reference: ReferenceDep, transport: OsrmTransportDep
) -> OrderDetail:
    """Создать сценарий ``cautious`` из ``base``: копия входов + погода ``cautious``, расчёт и сохранение.

    409 — осторожный сценарий уже есть или базовый ещё не рассчитан.
    """
    return service.create_cautious_scenario(settings, reference, order_id, transport)


@router.get("/{order_id}/scenarios/diff", responses=error_responses(404, 422))
def diff_scenarios(
    order_id: OrderId,
    a: Annotated[str, Query(min_length=1, max_length=64, description="id сценария A")],
    b: Annotated[str, Query(min_length=1, max_length=64, description="id сценария B")],
    settings: SettingsDep,
) -> ScenarioDiff:
    """Различающиеся входы двух сценариев (пути относительно ``CalcInputs``) и разности итогов дрона ``B − A``
    (``results``): время, стоимость, простой, итог с простоем, статусы проверки. ``null`` — нет данных хотя бы
    в одном сценарии."""
    return service.diff_scenarios(settings, order_id, a, b)


@router.put("/{order_id}/scenarios/{scenario_id}", responses=error_responses(404, 422))
def update_scenario(
    order_id: OrderId,
    scenario_id: ScenarioId,
    body: ScenarioUpdate,
    settings: SettingsDep,
    reference: ReferenceDep,
    transport: OsrmTransportDep,
) -> OrderDetail:
    """Изменить входы сценария, пересчитать и сохранить."""
    return service.update_scenario(settings, reference, order_id, scenario_id, body, transport)
