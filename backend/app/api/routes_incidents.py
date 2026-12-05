"""Сообщения о происшествии: чат с DeepSeek и запись очереди «Требует уточнения» (ARCHITECTURE §17.4)."""

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response, status

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses
from app.api.routes_ai import DeepSeekTransportDep
from app.domain.models import (
    IncidentCreate,
    IncidentDetail,
    IncidentFieldsUpdate,
    IncidentList,
    IncidentMessageCreate,
    IncidentStatus,
)
from app.services import incidents

router = APIRouter(tags=["incidents"])

IncidentId = Annotated[int, Path(ge=1, description="Номер происшествия")]


@router.get("/incidents", responses=error_responses(422))
def list_incidents(
    settings: SettingsDep,
    status_: Annotated[IncidentStatus | None, Query(alias="status")] = None,
) -> IncidentList:
    """Происшествия, новые сверху; ``status=needs_clarification`` — те, что ждут уточнения."""
    return incidents.list_incidents(settings, status_)


@router.post(
    "/incidents",
    status_code=status.HTTP_201_CREATED,
    responses={**error_responses(409, 422), 200: {"model": IncidentDetail, "description": "Повтор: то же происшествие"}},
)
def create_incident(body: IncidentCreate, response: Response, settings: SettingsDep) -> IncidentDetail:
    """Первое сообщение: сразу сохраняется и появляется в очереди. Модель не вызывается — обработка отдельным
    запросом ``/process``. Повтор с тем же ``operation_id`` — 200 и то же происшествие."""
    detail, created = incidents.create(settings, body)
    if not created:
        response.status_code = status.HTTP_200_OK
    return detail


@router.get("/incidents/{incident_id}", responses=error_responses(404, 422))
def get_incident(incident_id: IncidentId, settings: SettingsDep) -> IncidentDetail:
    return incidents.get_incident(settings, incident_id)


@router.post(
    "/incidents/{incident_id}/messages",
    status_code=status.HTTP_201_CREATED,
    responses={**error_responses(404, 409, 422), 200: {"model": IncidentDetail, "description": "Повтор сообщения"}},
)
def add_message(
    incident_id: IncidentId, body: IncidentMessageCreate, response: Response, settings: SettingsDep
) -> IncidentDetail:
    """Ответ пользователя в том же происшествии. Повтор с тем же ``operation_id`` — 200 без второго сообщения."""
    detail, created = incidents.add_message(settings, incident_id, body)
    if not created:
        response.status_code = status.HTTP_200_OK
    return detail


@router.post("/incidents/{incident_id}/process", responses=error_responses(404, 422))
def process_incident(
    incident_id: IncidentId,
    settings: SettingsDep,
    reference: ReferenceDep,
    deepseek: DeepSeekTransportDep,
    force: Annotated[bool, Query(description="Разобрать заново, даже если всё уже разобрано")] = False,
) -> IncidentDetail:
    """Разобрать историю моделью. Сбой модели — 200 с ``processing = failed`` и причиной; сообщения сохраняются.
    Если обязательных сведений достаточно — создаётся одна открытая заявка."""
    return incidents.process(settings, reference, incident_id, transport=deepseek, force=force)


@router.patch("/incidents/{incident_id}/fields", responses=error_responses(404, 409, 422))
def update_fields(
    incident_id: IncidentId, body: IncidentFieldsUpdate, settings: SettingsDep, reference: ReferenceDep
) -> IncidentDetail:
    """Исправить или подтвердить поля (источник — «подтверждено человеком»)."""
    return incidents.update_fields(settings, reference, incident_id, body)
