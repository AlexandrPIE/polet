"""Симуляция рейса (ARCHITECTURE §10, §12). Реализация — задача T2B."""

from typing import Annotated

from fastapi import APIRouter, Body, Path, status

from app.api.errors import error_responses, not_implemented
from app.domain.models import (
    SimulationConnectionRequest,
    SimulationControlRequest,
    SimulationCreate,
    SimulationView,
)

router = APIRouter(tags=["simulations"])

OrderId = Annotated[str, Path(min_length=1, max_length=64)]
SimulationId = Annotated[str, Path(min_length=1, max_length=64)]
OptionalControl = Annotated[SimulationControlRequest | None, Body()]


@router.post(
    "/orders/{order_id}/simulation",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(404, 409, 422, 501),
)
def create_simulation(order_id: OrderId, body: SimulationCreate) -> SimulationView:
    """Создать симуляцию по расписанию дрона из сценария (статус ``created``).

    409 — дрон в сценарии не проходит проверку модели или сценарий не рассчитан.
    """
    raise not_implemented("T2B")


@router.get("/simulations/{simulation_id}", responses=error_responses(404, 422, 501))
def get_simulation(simulation_id: SimulationId) -> SimulationView:
    """Текущее отображаемое состояние и видимый журнал. Перед ответом состояние продвигается ``advance``."""
    raise not_implemented("T2B")


@router.post("/simulations/{simulation_id}/start", responses=error_responses(404, 409, 422, 501))
def start_simulation(simulation_id: SimulationId, body: OptionalControl = None) -> SimulationView:
    """Запустить созданную симуляцию. Необязательное тело — ускорение."""
    raise not_implemented("T2B")


@router.post("/simulations/{simulation_id}/pause", responses=error_responses(404, 409, 422, 501))
def pause_simulation(simulation_id: SimulationId) -> SimulationView:
    """Пауза: модельное время останавливается."""
    raise not_implemented("T2B")


@router.post("/simulations/{simulation_id}/resume", responses=error_responses(404, 409, 422, 501))
def resume_simulation(simulation_id: SimulationId, body: OptionalControl = None) -> SimulationView:
    """Продолжить после паузы. Необязательное тело — новое ускорение."""
    raise not_implemented("T2B")


@router.post("/simulations/{simulation_id}/restart", responses=error_responses(404, 409, 422, 501))
def restart_simulation(simulation_id: SimulationId, body: OptionalControl = None) -> SimulationView:
    """Начать заново с модельного времени 0 (в т. ч. после остановки при перезапуске сервера)."""
    raise not_implemented("T2B")


@router.post("/simulations/{simulation_id}/connection", responses=error_responses(404, 409, 422, 501))
def set_simulation_connection(simulation_id: SimulationId, body: SimulationConnectionRequest) -> SimulationView:
    """Симулировать потерю (``lost``) или восстановление (``online``) связи."""
    raise not_implemented("T2B")
