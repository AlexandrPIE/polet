"""``GET /api/health``, ``GET /api/reference``."""

from datetime import UTC, datetime

from fastapi import APIRouter

from app import APP_VERSION
from app.api.deps import ReferenceDep
from app.api.errors import error_responses
from app.domain.engine import FORMULA_VERSION
from app.domain.models import Health, Reference

router = APIRouter(tags=["reference"])


@router.get("/health", responses=error_responses())
def get_health() -> Health:
    """Проверка живости и версия формулы."""
    return Health(status="ok", app_version=APP_VERSION, formula_version=FORMULA_VERSION, server_time=datetime.now(UTC))


@router.get("/reference", responses=error_responses())
def get_reference(reference: ReferenceDep) -> Reference:
    """Все справочники: точки, транспорт, погодные сценарии, зоны связи, пресеты груза,
    значения по умолчанию, источники, единицы, версия формулы."""
    return reference
