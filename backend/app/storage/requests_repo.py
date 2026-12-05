"""Заявки очереди в SQLite (ARCHITECTURE §11, §15.3).

Моменты хранятся строкой ISO 8601 со смещением ``+09:00``. ``plan_id`` и ``plan_direction`` берутся из
активной связи ``plan_requests``. Изменения — условным ``UPDATE`` по версии и состоянию: 0 затронутых
строк означает, что запись изменилась или ушла из нужного состояния.
"""

from datetime import datetime
import sqlite3
from typing import Any, Literal

from app.domain.models import (
    Provenance,
    ProvenanceKind,
    Request,
    RequestCargo,
    RequestCreate,
    RequestState,
)

_SELECT = """
SELECT r.*, pr.plan_id AS plan_id, pr.direction AS plan_direction, i.id AS incident_id
FROM requests r
LEFT JOIN plan_requests pr ON pr.request_id = r.id AND pr.active = 1
LEFT JOIN incidents i ON i.request_id = r.id
"""

_PROVENANCE: dict[str, Provenance] = {
    "synthetic": Provenance(
        kind="synthetic",
        source_id="polet-model",
        note="Синтетическая демонстрационная заявка; площадки, груз, время и ставки условные",
    ),
    "user_input": Provenance(kind="user_input", note="Заявка введена оператором"),
    "incident_chat": Provenance(
        kind="user_input",
        note=(
            "Заявка создана из сообщения о происшествии: обязательные поля взяты из слов пользователя "
            "или подтверждены человеком; вид груза и приоритет могли быть предложены моделью"
        ),
    ),
}


def provenance_for(kind: str) -> Provenance:
    return _PROVENANCE.get(kind) or Provenance(kind="unknown")


def _iso(value: datetime) -> str:
    return value.isoformat()


def _row_to_request(row: sqlite3.Row) -> Request:
    return Request(
        id=row["id"],
        version=row["version"],
        origin_id=row["origin_id"],
        destination_id=row["destination_id"],
        recipient_unit=row["recipient_unit"],
        cargo=RequestCargo(
            name=row["cargo_name"],
            kind=row["cargo_kind"],
            units=row["units"],
            weight_kg=row["weight_kg"],
            divisible=bool(row["divisible"]),
        ),
        created_at=datetime.fromisoformat(row["created_at"]),
        ready_at=datetime.fromisoformat(row["ready_at"]),
        deadline_at=datetime.fromisoformat(row["deadline_at"]),
        priority=row["priority"],
        reason=row["reason"],
        causes_downtime=bool(row["causes_downtime"]),
        downtime_rate_rub_per_min=row["downtime_rate_rub_per_min"],
        state=row["state"],
        plan_id=row["plan_id"],
        plan_direction=row["plan_direction"],
        linked_forward_request_id=row["linked_forward_request_id"],
        source_order_id=row["source_order_id"],
        incident_id=row["incident_id"],
        provenance=provenance_for(row["provenance_kind"]),
        updated_at=datetime.fromisoformat(row["updated_at"]),
    )


def _editable_columns(fields: RequestCreate) -> dict[str, Any]:
    """Поля, которые задаёт оператор, → столбцы таблицы."""
    return {
        "origin_id": fields.origin_id,
        "destination_id": fields.destination_id,
        "recipient_unit": fields.recipient_unit,
        "cargo_name": fields.cargo.name,
        "cargo_kind": fields.cargo.kind,
        "units": fields.cargo.units,
        "weight_kg": fields.cargo.weight_kg,
        "divisible": int(fields.cargo.divisible),
        "ready_at": _iso(fields.ready_at),
        "deadline_at": _iso(fields.deadline_at),
        "priority": fields.priority,
        "reason": fields.reason,
        "causes_downtime": int(fields.causes_downtime),
        "downtime_rate_rub_per_min": fields.downtime_rate_rub_per_min,
    }


def to_create(request: Request) -> RequestCreate:
    """Текущие поля оператора заявки — основа для слияния с изменением (``PATCH``)."""
    return RequestCreate(
        origin_id=request.origin_id,
        destination_id=request.destination_id,
        recipient_unit=request.recipient_unit,
        cargo=request.cargo,
        ready_at=request.ready_at,
        deadline_at=request.deadline_at,
        priority=request.priority,
        reason=request.reason,
        causes_downtime=request.causes_downtime,
        downtime_rate_rub_per_min=request.downtime_rate_rub_per_min,
    )


def insert(
    conn: sqlite3.Connection,
    fields: RequestCreate,
    *,
    created_at: datetime,
    updated_at: datetime,
    provenance_kind: ProvenanceKind | Literal["incident_chat"],
    state: RequestState = "open",
    request_id: int | None = None,
    seed_key: str | None = None,
    linked_forward_request_id: int | None = None,
    source_order_id: str | None = None,
    source_direction: str | None = None,
) -> int | None:
    """Вставить заявку; вернуть id. С ``seed_key`` — ``ON CONFLICT DO NOTHING``: при повторе вернуть ``None``."""
    columns: dict[str, Any] = {
        **_editable_columns(fields),
        "created_at": _iso(created_at),
        "updated_at": _iso(updated_at),
        "state": state,
        "provenance_kind": provenance_kind,
        "linked_forward_request_id": linked_forward_request_id,
        "source_order_id": source_order_id,
        "source_direction": source_direction,
        "seed_key": seed_key,
    }
    if request_id is not None:
        columns["id"] = request_id
    names = ", ".join(columns)
    marks = ", ".join(f":{c}" for c in columns)
    sql = f"INSERT INTO requests ({names}) VALUES ({marks})"
    if seed_key is not None:
        sql += " ON CONFLICT DO NOTHING"
    cur = conn.execute(sql, columns)
    if cur.rowcount == 0:
        return None
    return int(cur.lastrowid) if cur.lastrowid is not None else None


def get(conn: sqlite3.Connection, request_id: int) -> Request | None:
    row = conn.execute(_SELECT + " WHERE r.id = ?", (request_id,)).fetchone()
    return None if row is None else _row_to_request(row)


def list_all(conn: sqlite3.Connection) -> list[Request]:
    """Все заявки (фильтры и порядок — ``domain/queue.py``; демо-объёмы невелики)."""
    return [_row_to_request(r) for r in conn.execute(_SELECT + " ORDER BY r.id").fetchall()]


def list_by_source_order(conn: sqlite3.Connection, order_id: str) -> list[Request]:
    """Заявки, созданные из расчёта (§15.10): прямая, затем обратная."""
    rows = conn.execute(
        _SELECT + " WHERE r.source_order_id = ? ORDER BY CASE r.source_direction WHEN 'forward' THEN 0 ELSE 1 END, r.id",
        (order_id,),
    ).fetchall()
    return [_row_to_request(r) for r in rows]


def delete_all(conn: sqlite3.Connection) -> None:
    """Удалить все заявки (сброс демо, §15.11) и сообщения о происшествии — они записи той же очереди.
    Связи с планами должны быть удалены раньше."""
    conn.execute("DELETE FROM incidents")
    conn.execute("UPDATE requests SET linked_forward_request_id = NULL")
    conn.execute("DELETE FROM requests")


def update_fields(
    conn: sqlite3.Connection,
    request_id: int,
    expected_version: int,
    fields: RequestCreate,
    *,
    updated_at: datetime,
) -> bool:
    """Заменить поля открытой заявки нужной версии; версия растёт. ``False`` — версия или состояние не те."""
    columns = _editable_columns(fields)
    assignments = ", ".join(f"{c} = :{c}" for c in columns)
    cur = conn.execute(
        f"UPDATE requests SET {assignments}, version = version + 1, updated_at = :updated_at "
        "WHERE id = :id AND version = :expected_version AND state = 'open'",
        {**columns, "updated_at": _iso(updated_at), "id": request_id, "expected_version": expected_version},
    )
    return cur.rowcount == 1


def set_state(
    conn: sqlite3.Connection,
    request_id: int,
    *,
    from_state: RequestState,
    to_state: RequestState,
    updated_at: datetime,
    expected_version: int | None = None,
) -> bool:
    """Условный переход состояния (версия растёт). ``expected_version = None`` — без сверки версии."""
    sql = "UPDATE requests SET state = ?, version = version + 1, updated_at = ? WHERE id = ? AND state = ?"
    params: list[Any] = [to_state, _iso(updated_at), request_id, from_state]
    if expected_version is not None:
        sql += " AND version = ?"
        params.append(expected_version)
    return conn.execute(sql, params).rowcount == 1

