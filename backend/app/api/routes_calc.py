"""``POST /api/calculate`` — расчёт без сохранения (ARCHITECTURE D3)."""

from fastapi import APIRouter

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.api.routes_routes import OsrmTransportDep
from app.domain.models import CalcInputs, CalculationResult
from app.services import orders as orders_service

router = APIRouter(tags=["calculation"])


@router.post("/calculate", responses=error_responses(422, 501))
def calculate(
    inputs: CalcInputs, reference: ReferenceDep, settings: SettingsDep, transport: OsrmTransportDep
) -> CalculationResult:
    """Расчёт для живого предпросмотра: ``CalcInputs`` → ``CalculationResult``. Ничего не сохраняет.

    422 — ошибки входов (в т. ч. неизвестные точки или дрон) с путями полей.
    """
    return orders_service.calculate_inputs(settings, reference, inputs, transport=transport)
