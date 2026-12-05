"""Очередь заявок (ARCHITECTURE §15.3): чтение очереди, создание, изменение, отмена, сиды.

Ошибки — у конкретных полей (``fields[].path``), по-русски. Изменять и отменять можно только открытую заявку;
версия сверяется с ``expected_version`` и растёт при каждом изменении записи.
"""

from collections.abc import Collection, Sequence
from datetime import datetime
import sqlite3

from pydantic import ValidationError

from app.api.errors import ApiError, conflict, conflict_at, field_error, not_found, validation_error, validation_error_from_pydantic
from app.config import Settings
from app.data.reference import RequestSeed, point_by_id
from app.domain import queue
from app.domain.models import (
    ErrorField,
    Reference,
    Request,
    RequestCancel,
    RequestCreate,
    RequestPriority,
    RequestQueue,
    RequestRow,
    RequestState,
    RequestUpdate,
)
from app.services import clock as clock_service
from app.storage import requests_repo as repo
from app.storage.db import connection


def _check_points(reference: Reference, fields: RequestCreate) -> None:
    errors: list[ErrorField] = []
    if point_by_id(reference, fields.origin_id) is None:
        errors.append(ErrorField(path="origin_id", message=f"Неизвестный пункт отправления: {fields.origin_id}"))
    if point_by_id(reference, fields.destination_id) is None:
        errors.append(ErrorField(path="destination_id", message=f"Неизвестный пункт назначения: {fields.destination_id}"))
    if errors:
        raise validation_error(errors)


def unavailable_message(request: Request) -> str:
    """Почему заявку нельзя изменить или отменить."""
    match request.state:
        case "assigned":
            if request.plan_id is not None:
                return f"Заявка № {request.id} назначена в план № {request.plan_id}. Сначала отмените план № {request.plan_id}"
            return f"Заявка № {request.id} уже назначена"
        case "in_transit":
            return f"Заявка № {request.id} в пути — изменить или отменить её нельзя"
        case "delivered":
            return f"Заявка № {request.id} доставлена — изменить или отменить её нельзя"
        case "cancelled":
            return f"Заявка № {request.id} отменена — изменить её нельзя"
        case _:
            return f"Заявка № {request.id} недоступна"


def _ensure_editable(request: Request, expected_version: int) -> None:
    if not queue.is_editable(request):
        raise conflict(unavailable_message(request), "request_unavailable")
    if request.version != expected_version:
        raise conflict_at(
            "version_conflict",
            "expected_version",
            f"Заявка № {request.id} изменена: актуальная версия {request.version}, в запросе {expected_version}. "
            "Обновите данные",
        )


def _raise_after_lost_race(current: Request | None, request_id: int, expected_version: int) -> ApiError:
    """Условное обновление не затронуло строку: запись изменилась между чтением и записью."""
    if current is None:
        return not_found(f"Заявка № {request_id} не найдена")
    try:
        _ensure_editable(current, expected_version)
    except ApiError as exc:
        return exc
    return conflict("Заявка изменилась во время сохранения. Обновите данные", "version_conflict")


# ---------------------------------------------------------------------------
# Операции
# ---------------------------------------------------------------------------


def get_queue(
    settings: Settings,
    reference: Reference,
    *,
    point_id: str | None = None,
    states: Collection[RequestState] | None = None,
    priorities: Collection[RequestPriority] | None = None,
) -> RequestQueue:
    if point_id is not None and point_by_id(reference, point_id) is None:
        raise field_error("point_id", f"Неизвестная точка: {point_id}")
    with connection(settings.db_path) as conn:
        now = clock_service.read_clock(conn, settings.scenario_clock)
        requests = repo.list_all(conn)
    items, counts = queue.build_queue(
        requests,
        now,
        [p.id for p in reference.points],
        point_id=point_id,
        states=states,
        priorities=priorities,
    )
    return RequestQueue(clock=clock_service.to_model(now), items=items, open_count_by_point=counts)


def get_request(settings: Settings, request_id: int) -> RequestRow:
    with connection(settings.db_path) as conn:
        now = clock_service.read_clock(conn, settings.scenario_clock)
        request = repo.get(conn, request_id)
    if request is None:
        raise not_found(f"Заявка № {request_id} не найдена")
    return queue.to_row(request, now)


def create_request(settings: Settings, reference: Reference, body: RequestCreate) -> RequestRow:
    _check_points(reference, body)
    with connection(settings.db_path) as conn:
        now = clock_service.read_clock(conn, settings.scenario_clock)
        new_id = repo.insert(
            conn, body, created_at=now, updated_at=clock_service.wall_now(), provenance_kind="user_input"
        )
        assert new_id is not None
        created = repo.get(conn, new_id)
    assert created is not None
    return queue.to_row(created, now)


def update_request(settings: Settings, reference: Reference, request_id: int, body: RequestUpdate) -> RequestRow:
    with connection(settings.db_path) as conn:
        now = clock_service.read_clock(conn, settings.scenario_clock)
        current = repo.get(conn, request_id)
        if current is None:
            raise not_found(f"Заявка № {request_id} не найдена")
        _ensure_editable(current, body.expected_version)
        patch = body.model_dump(exclude_unset=True, exclude={"expected_version"})
        if not patch:
            return queue.to_row(current, now)
        try:
            fields = RequestCreate.model_validate(repo.to_create(current).model_dump() | patch)
        except ValidationError as exc:
            raise validation_error_from_pydantic(exc) from exc
        _check_points(reference, fields)
        if not repo.update_fields(conn, request_id, body.expected_version, fields, updated_at=clock_service.wall_now()):
            raise _raise_after_lost_race(repo.get(conn, request_id), request_id, body.expected_version)
        updated = repo.get(conn, request_id)
    assert updated is not None
    return queue.to_row(updated, now)


def cancel_request(settings: Settings, request_id: int, body: RequestCancel) -> RequestRow:
    with connection(settings.db_path) as conn:
        now = clock_service.read_clock(conn, settings.scenario_clock)
        current = repo.get(conn, request_id)
        if current is None:
            raise not_found(f"Заявка № {request_id} не найдена")
        _ensure_editable(current, body.expected_version)
        ok = repo.set_state(
            conn,
            request_id,
            from_state="open",
            to_state="cancelled",
            updated_at=clock_service.wall_now(),
            expected_version=body.expected_version,
        )
        if not ok:
            raise _raise_after_lost_race(repo.get(conn, request_id), request_id, body.expected_version)
        cancelled = repo.get(conn, request_id)
    assert cancelled is not None
    return queue.to_row(cancelled, now)


def seed_demo(settings: Settings, seeds: Sequence[RequestSeed]) -> None:
    """Часы сценария и синтетические заявки 101–104 при старте. Идемпотентно: существующие записи
    (в том числе изменённые оператором) не трогаются; следующая созданная заявка получает № 105."""
    with connection(settings.db_path) as conn:
        clock = clock_service.ensure_clock(conn, settings.scenario_clock)
        insert_seeds(conn, seeds, clock)


def insert_seeds(conn: sqlite3.Connection, seeds: Sequence[RequestSeed], clock: datetime) -> None:
    """Вставить синтетические заявки (``ON CONFLICT DO NOTHING``) в открытой транзакции; моменты — от ``clock``."""
    wall = clock_service.wall_now()
    for seed in seeds:
        repo.insert(
            conn,
            seed.to_create(clock),
            created_at=seed.at(clock, seed.created_offset_min),
            updated_at=wall,
            provenance_kind="synthetic",
            request_id=seed.id,
            seed_key=seed.seed_key,
        )
