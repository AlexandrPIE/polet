"""Обратный груз, планы рейсов, сброс демо (ARCHITECTURE §15.5–15.7, §15.11, §12).

Объявлены с моделями запроса и ответа; реализация — следующие задачи (сервис планов, симуляция плана).
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, status

from app.api.errors import error_responses, not_implemented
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

router = APIRouter(tags=["plans"])

RequestIdPath = Annotated[int, Path(ge=1, description="Номер прямой заявки")]
PlanIdPath = Annotated[int, Path(ge=1, description="Номер плана")]

PLANS_TASK = "«План рейса»"


@router.post("/requests/{request_id}/return-candidates", responses=error_responses(404, 409, 422, 501))
def find_return_candidates(request_id: RequestIdPath, body: ReturnCandidatesRequest) -> ReturnCandidates:
    """Встречные открытые заявки Б → А для прямой заявки А → Б с вердиктом варианта «с грузом» для заданных
    транспорта, старта и условий. Порядок: on_time, late, restricted; внутри — порядок очереди."""
    raise not_implemented(PLANS_TASK)


@router.get("/requests/{request_id}/return-candidates", responses=error_responses(404, 409, 422, 501))
def find_return_candidates_default(
    request_id: RequestIdPath,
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
    raise not_implemented(PLANS_TASK)


@router.post("/plans/preview", responses=error_responses(404, 409, 422, 501))
def preview_plan(body: PlanSelection) -> PlanPreview:
    """Два варианта плана (порожний и с обратным грузом), разница, кандидаты, условия подтверждения.
    Ничего не резервирует. Устаревшая версия заявки — 409 ``version_conflict``."""
    raise not_implemented(PLANS_TASK)


@router.post(
    "/plans",
    status_code=status.HTTP_201_CREATED,
    responses={
        **error_responses(404, 409, 422, 501),
        200: {"model": PlanDetail, "description": "Повтор с тем же ключом и содержимым: тот же план"},
    },
)
def confirm_plan(body: PlanConfirm) -> PlanDetail:
    """Подтвердить план: в одной транзакции зарезервировать заявки и сохранить план со снимком расчёта.

    409: ``idempotency_conflict``, ``stale_preview``, ``plan_not_confirmable``, ``lateness_not_accepted``,
    ``request_unavailable`` (путь поля — ``forward`` или ``return_choice``), ``version_conflict``.
    """
    raise not_implemented(PLANS_TASK)


@router.get("/plans", responses=error_responses(422, 501))
def list_plans(
    status_filter: Annotated[
        list[PlanStatus] | None, Query(alias="status", description="Повторяемый; по умолчанию — все")
    ] = None,
) -> list[PlanSummary]:
    """Список планов, новые первыми."""
    raise not_implemented(PLANS_TASK)


@router.get("/plans/{plan_id}", responses=error_responses(404, 422, 501))
def get_plan(plan_id: PlanIdPath) -> PlanDetail:
    """Сохранённый план со снимком предпросмотра на момент подтверждения."""
    raise not_implemented(PLANS_TASK)


@router.post("/plans/{plan_id}/cancel", responses=error_responses(404, 409, 422, 501))
def cancel_plan(plan_id: PlanIdPath) -> PlanDetail:
    """Отменить план до начала исполнения: заявки возвращаются в «Открыта». Начатый или завершённый план —
    409 ``plan_already_started``."""
    raise not_implemented(PLANS_TASK)


@router.post(
    "/plans/{plan_id}/simulation",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(404, 409, 422, 501),
)
def create_plan_simulation(plan_id: PlanIdPath, body: PlanSimulationCreate) -> SimulationView:
    """Создать симуляцию плана из снимка (одна на план; статус ``created``). Состояния заявок меняются по
    видимым событиям симуляции (§15.7)."""
    raise not_implemented("«Симуляция плана»")


@router.post("/demo/reset", responses=error_responses(501))
def reset_demo() -> RequestQueue:
    """Вернуть очередь и планы к исходному демо-состоянию (P1, §15.11). Ответ — очередь по умолчанию."""
    raise not_implemented("«Сброс демо», P1")
