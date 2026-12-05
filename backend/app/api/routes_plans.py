"""Обратный груз, планы рейсов, сброс демо (ARCHITECTURE §15.5–15.7, §15.11, §12).

Логика — ``services/plans.py``, симуляция плана и переходы состояний — ``services/plan_simulation.py``.
Перед чтением планов идущие симуляции планов продвигаются до текущего момента (``advance_active_plans``),
поэтому статусы планов и заявок актуальны без опроса ``/simulations/{id}``.
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.api.routes_routes import OsrmTransportDep
from app.domain.models import (
    Mode,
    PlanConfirm,
    PlanDetail,
    PlanPreview,
    PlanSelection,
    PlanSimulationCreate,
    PlanStatus,
    PlanSummary,
    RequestQueue,
    ReturnCandidates,
    ReturnCandidatesRequest,
    ScenarioDateTime,
    SimulationView,
    WeatherPresetId,
)
from app.services import demo as demo_service
from app.services import plan_simulation
from app.services import plans as plans_service

router = APIRouter(tags=["plans"])

RequestIdPath = Annotated[int, Path(ge=1, description="Номер прямой заявки")]
PlanIdPath = Annotated[int, Path(ge=1, description="Номер плана")]


@router.post("/requests/{request_id}/return-candidates", responses=error_responses(404, 409, 422))
def find_return_candidates(
    request_id: RequestIdPath,
    body: ReturnCandidatesRequest,
    settings: SettingsDep,
    reference: ReferenceDep,
    transport: OsrmTransportDep,
) -> ReturnCandidates:
    """Встречные открытые заявки Б → А для прямой заявки А → Б с вердиктом варианта «с грузом» для заданных
    транспорта, старта и условий. Порядок: on_time, late, restricted; внутри — порядок очереди."""
    return plans_service.return_candidates(settings, reference, request_id, body, transport)


@router.get("/requests/{request_id}/return-candidates", responses=error_responses(404, 409, 422))
def find_return_candidates_default(
    request_id: RequestIdPath,
    settings: SettingsDep,
    reference: ReferenceDep,
    transport: OsrmTransportDep,
    mode: Annotated[Mode, Query()],
    drone_id: Annotated[
        str | None, Query(min_length=1, max_length=64, description="По умолчанию — defaults.plan_drone_id")
    ] = None,
    start_at: Annotated[
        ScenarioDateTime | None,
        Query(description="ISO 8601 со смещением (знак «+» кодируется как %2B); по умолчанию — часы сценария"),
    ] = None,
    weather_preset: Annotated[
        WeatherPresetId | None, Query(description="По умолчанию — defaults.weather_preset")
    ] = None,
) -> ReturnCandidates:
    """То же, что ``POST``, с условиями по умолчанию из справочника (инфраструктура — из точек)."""
    return plans_service.return_candidates_default(
        settings, reference, request_id, mode=mode, drone_id=drone_id, start_at=start_at,
        weather_preset=weather_preset, transport=transport,
    )


@router.post("/plans/preview", responses=error_responses(404, 409, 422))
def preview_plan(
    body: PlanSelection, settings: SettingsDep, reference: ReferenceDep, transport: OsrmTransportDep
) -> PlanPreview:
    """Два варианта плана (порожний и с обратным грузом), разница, кандидаты, условия подтверждения.
    Ничего не резервирует. Устаревшая версия заявки — 409 ``version_conflict``."""
    return plans_service.preview_plan(settings, reference, body, transport)


@router.post(
    "/plans",
    status_code=status.HTTP_201_CREATED,
    responses={
        **error_responses(404, 409, 422),
        201: {"description": "План подтверждён: заявки зарезервированы"},
        200: {"model": PlanDetail, "description": "Повтор с тем же ключом и содержимым: тот же план"},
    },
)
def confirm_plan(
    body: PlanConfirm,
    response: Response,
    settings: SettingsDep,
    reference: ReferenceDep,
    transport: OsrmTransportDep,
) -> PlanDetail:
    """Подтвердить план: в одной транзакции зарезервировать заявки и сохранить план со снимком расчёта.

    409: ``idempotency_conflict``, ``stale_preview``, ``plan_not_confirmable``, ``lateness_not_accepted``,
    ``request_unavailable`` (путь поля — ``forward`` или ``return_choice``), ``version_conflict``.
    """
    detail, created = plans_service.confirm_plan(settings, reference, body, transport)
    if not created:
        response.status_code = status.HTTP_200_OK
    return detail


@router.get("/plans", responses=error_responses(422))
def list_plans(
    settings: SettingsDep,
    status_filter: Annotated[
        list[PlanStatus] | None, Query(alias="status", description="Повторяемый; по умолчанию — все")
    ] = None,
) -> list[PlanSummary]:
    """Список планов, новые первыми."""
    plan_simulation.advance_active_plans(settings)
    return plans_service.list_plans(settings, status_filter)


@router.get("/plans/{plan_id}", responses=error_responses(404, 422))
def get_plan(plan_id: PlanIdPath, settings: SettingsDep) -> PlanDetail:
    """Сохранённый план со снимком предпросмотра на момент подтверждения."""
    plan_simulation.advance_active_plans(settings)
    return plans_service.get_plan(settings, plan_id)


@router.post("/plans/{plan_id}/cancel", responses=error_responses(404, 409, 422))
def cancel_plan(plan_id: PlanIdPath, settings: SettingsDep) -> PlanDetail:
    """Отменить план до начала исполнения: заявки возвращаются в «Открыта». Начатый или завершённый план —
    409 ``plan_already_started``."""
    return plans_service.cancel_plan(settings, plan_id)


@router.post(
    "/plans/{plan_id}/simulation",
    status_code=status.HTTP_201_CREATED,
    responses={
        **error_responses(404, 409, 422),
        201: {"description": "Симуляция плана создана (статус `created`)"},
        200: {"model": SimulationView, "description": "Симуляция плана уже есть: она же, ускорение из тела не применяется"},
    },
)
def create_plan_simulation(
    plan_id: PlanIdPath, body: PlanSimulationCreate, response: Response, settings: SettingsDep, reference: ReferenceDep
) -> SimulationView:
    """Создать симуляцию плана из снимка (одна на план; статус ``created``) — 201. Повтор возвращает уже
    созданную симуляцию — 200. Состояния заявок меняются по видимым событиям симуляции (§15.7).

    409 — план отменён или уже не «Подтверждён» без симуляции, транспорт плана не проходит проверку модели.
    """
    view, created = plan_simulation.create_plan_simulation(settings, reference, plan_id, body.speedup)
    if not created:
        response.status_code = status.HTTP_200_OK
    return view


@router.post("/demo/reset", responses=error_responses())
def reset_demo(settings: SettingsDep, reference: ReferenceDep) -> RequestQueue:
    """Вернуть очередь и планы к исходному демо-состоянию (P1, §15.11). Ответ — очередь по умолчанию."""
    return demo_service.reset_demo(settings, reference)
