"""Помощник DeepSeek: состояние подключения, набор модельных сценариев, оценка по набору (ARCHITECTURE §17)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, status
import httpx

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.api.routes_routes import OsrmTransportDep
from app.domain.models import AiEstimate, AiEstimateCreate, AiProviderInfo, ScenarioDatasetInfo
from app.services import ai_estimate, deepseek_client, scenario_data

router = APIRouter(tags=["ai"])


def get_deepseek_transport(request: Request) -> httpx.BaseTransport | None:
    """Транспорт ``httpx`` к провайдеру модели: ``None`` — сеть; тесты подставляют свой в ``app.state``."""
    return getattr(request.app.state, "deepseek_transport", None)


DeepSeekTransportDep = Annotated[httpx.BaseTransport | None, Depends(get_deepseek_transport)]
EstimateId = Annotated[str, Path(min_length=1, max_length=64)]


@router.get("/ai/status")
def get_ai_status(settings: SettingsDep) -> AiProviderInfo:
    """Настроена ли модель: какие переменные не заданы, имя модели, хост провайдера. Ключ не возвращается."""
    return deepseek_client.provider_info(settings)


@router.get("/ai/dataset")
def get_ai_dataset() -> ScenarioDatasetInfo:
    """Сведения о наборе модельных сценариев: как создан, сколько записей, диапазоны."""
    return scenario_data.load_dataset().info


@router.post("/ai/estimates", status_code=status.HTTP_201_CREATED, responses=error_responses(422))
def create_estimate(
    body: AiEstimateCreate,
    settings: SettingsDep,
    reference: ReferenceDep,
    osrm: OsrmTransportDep,
    deepseek: DeepSeekTransportDep,
) -> AiEstimate:
    """Оценка DeepSeek по набору для входов свободного расчёта. Ответ модели проверяется на сервере; сбой модели — не
    ошибка HTTP, а оценка со статусом причины и «Нет данных». Результат сохраняется со снимком входа."""
    return ai_estimate.create_estimate(settings, reference, body, osrm_transport=osrm, deepseek_transport=deepseek)


@router.get("/ai/estimates/{estimate_id}", responses=error_responses(404, 422))
def get_estimate(estimate_id: EstimateId, settings: SettingsDep) -> AiEstimate:
    """Сохранённая оценка со своими исходными данными."""
    return ai_estimate.get_estimate(settings, estimate_id)
