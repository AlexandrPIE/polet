"""``POST /api/calculate`` — расчёт без сохранения (ARCHITECTURE D3)."""

from fastapi import APIRouter

from app.api.deps import ReferenceDep
from app.api.errors import error_responses, not_implemented
from app.domain.models import CalcInputs, CalculationResult

router = APIRouter(tags=["calculation"])


@router.post("/calculate", responses=error_responses(422, 501))
def calculate(inputs: CalcInputs, reference: ReferenceDep) -> CalculationResult:
    """Расчёт для живого предпросмотра: ``CalcInputs`` → ``CalculationResult``. Ничего не сохраняет.

    422 — ошибки входов (в т. ч. неизвестные точки или дрон) с путями полей.
    """
    raise not_implemented("T1B")
