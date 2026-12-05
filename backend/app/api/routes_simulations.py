"""Симуляция рейса (ARCHITECTURE §10, §12). Логика — ``services/simulations.py``, ``domain/simulation.py``."""

from typing import Annotated

from fastapi import APIRouter, Body, Path, status

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.domain.models import (
    SimulationConnectionRequest,
    SimulationControlRequest,
    SimulationCreate,
    SimulationView,
)
from app.services import simulations as service

router = APIRouter(tags=["simulations"])

OrderId = Annotated[str, Path(min_length=1, max_length=64)]
SimulationId = Annotated[str, Path(min_length=1, max_length=64)]
OptionalControl = Annotated[SimulationControlRequest | None, Body()]


def _speedup(body: SimulationControlRequest | None) -> int | None:
    return None if body is None else body.speedup


@router.post(
    "/orders/{order_id}/simulation",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(404, 409, 422, 501),
)
def create_simulation(
    order_id: OrderId, body: SimulationCreate, settings: SettingsDep, reference: ReferenceDep
) -> SimulationView:
    """Создать симуляцию по расписанию дрона из сценария (статус ``created``).

    409 — дрон в сценарии не проходит проверку модели или сценарий не рассчитан.
    """
    return service.create_order_simulation(settings, reference, order_id, body)


@router.get("/simulations/{simulation_id}", responses=error_responses(404, 422, 501))
def get_simulation(simulation_id: SimulationId, settings: SettingsDep) -> SimulationView:
    """Текущее отображаемое состояние и видимый журнал. Перед ответом состояние продвигается ``advance``."""
    return service.get_simulation(settings, simulation_id)


@router.post("/simulations/{simulation_id}/start", responses=error_responses(404, 409, 422, 501))
def start_simulation(simulation_id: SimulationId, settings: SettingsDep, body: OptionalControl = None) -> SimulationView:
    """Запустить созданную симуляцию. Необязательное тело — ускорение."""
    return service.start_simulation(settings, simulation_id, _speedup(body))


@router.post("/simulations/{simulation_id}/pause", responses=error_responses(404, 409, 422, 501))
def pause_simulation(simulation_id: SimulationId, settings: SettingsDep) -> SimulationView:
    """Пауза: модельное время останавливается."""
    return service.pause_simulation(settings, simulation_id)


@router.post("/simulations/{simulation_id}/resume", responses=error_responses(404, 409, 422, 501))
def resume_simulation(simulation_id: SimulationId, settings: SettingsDep, body: OptionalControl = None) -> SimulationView:
    """Продолжить после паузы. Необязательное тело — новое ускорение."""
    return service.resume_simulation(settings, simulation_id, _speedup(body))


@router.post("/simulations/{simulation_id}/restart", responses=error_responses(404, 409, 422, 501))
def restart_simulation(simulation_id: SimulationId, settings: SettingsDep, body: OptionalControl = None) -> SimulationView:
    """Начать заново с модельного времени 0 (в т. ч. после остановки при перезапуске сервера)."""
    return service.restart_simulation(settings, simulation_id, _speedup(body))


@router.post("/simulations/{simulation_id}/connection", responses=error_responses(404, 409, 422, 501))
def set_simulation_connection(
    simulation_id: SimulationId, body: SimulationConnectionRequest, settings: SettingsDep
) -> SimulationView:
    """Симулировать потерю (``lost``) или восстановление (``online``) связи."""
    return service.set_connection(settings, simulation_id, body.state)
