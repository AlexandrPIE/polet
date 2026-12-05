"""Аналитика полётов (ARCHITECTURE §16). Логика — ``services/analytics.py`` и ``domain/analytics.py``.

Перед чтением идущие симуляции планов продвигаются до текущего момента (как при чтении планов), поэтому
рейсы планов в отчёте — в том же состоянии, что и в мониторинге.
"""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Path, Query

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.domain.models import AnalyticsReport, FlightDetail
from app.services import analytics as analytics_service
from app.services import plan_simulation

router = APIRouter(tags=["analytics"])


@router.get("/analytics", responses=error_responses(422))
def get_analytics(
    settings: SettingsDep,
    reference: ReferenceDep,
    days: Annotated[int, Query(ge=1, le=60, description="Длина периода в сутках до часов сценария")] = 30,
    from_date: Annotated[
        date | None, Query(alias="from", description="Дата начала (местная, +09:00); вместе с to заменяет days")
    ] = None,
    to_date: Annotated[
        date | None, Query(alias="to", description="Дата конца включительно; позже часов сценария — обрезается")
    ] = None,
) -> AnalyticsReport:
    """Сводные показатели, итоги рейсов, диаграмма грузов, модельный эффект и история рейсов дронов за один период
    по дате отправления: последние ``days`` суток до часов сценария или календарные даты ``from``…``to``."""
    plan_simulation.advance_active_plans(settings)
    return analytics_service.report(settings, reference, days, from_date, to_date)


@router.get("/analytics/flights/{flight_id}", responses=error_responses(404, 422))
def get_flight(
    flight_id: Annotated[str, Path(min_length=1, max_length=64, description="id рейса: archive-NN или plan-N")],
    settings: SettingsDep,
    reference: ReferenceDep,
) -> FlightDetail:
    """Подробности рейса: маршрут, связанные заявки, плановое и фактическое время, итог каждого груза, события."""
    plan_simulation.advance_active_plans(settings)
    return analytics_service.flight_detail(settings, reference, flight_id)
