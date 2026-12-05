"""Оценки DeepSeek и сообщения о происшествии в SQLite (ARCHITECTURE §11, §17).

Оценка хранится целиком (``AiEstimate`` JSON): снимок входа, найденные записи, ответ модели, итог проверки.
Происшествие — строка ``incidents`` (поля JSON, состояние обработки, ссылка на заявку) и сообщения чата.
Изменения происшествия — условным ``UPDATE`` по версии: 0 строк — запись изменилась параллельно.
"""

from datetime import datetime
import json
import sqlite3
from typing import Any

from app.domain.models import (
    AiCallError,
    AiEstimate,
    IncidentFields,
    IncidentMessage,
    IncidentMessageRole,
    IncidentProcessing,
    IncidentStatus,
)

# ── Оценки ───────────────────────────────────────────────────────────────


def insert_estimate(conn: sqlite3.Connection, estimate: AiEstimate) -> None:
    conn.execute(
        "INSERT INTO ai_estimates (id, created_at, order_id, inputs_hash, status, model, record_json) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            estimate.id,
            estimate.created_at.isoformat(),
            estimate.order_id,
            estimate.inputs_hash,
            estimate.status,
            estimate.model,
            estimate.model_dump_json(),
        ),
    )


def get_estimate(conn: sqlite3.Connection, estimate_id: str) -> AiEstimate | None:
    row = conn.execute("SELECT record_json FROM ai_estimates WHERE id = ?", (estimate_id,)).fetchone()
    if row is None:
        return None
    # Оценки, сохранённые до перехода на DeepSeek, помечали строку дрона как «qwen_estimate».
    raw = str(row["record_json"]).replace('"source":"qwen_estimate"', '"source":"deepseek_estimate"')
    return AiEstimate.model_validate_json(raw)


# ── Происшествия ─────────────────────────────────────────────────────────


class IncidentRow:
    """Строка ``incidents`` в удобном виде."""

    def __init__(self, row: sqlite3.Row):
        self.id: int = row["id"]
        self.version: int = row["version"]
        self.status: IncidentStatus = row["status"]
        self.processing: IncidentProcessing = row["processing"]
        raw_fields = json.loads(row["fields_json"])
        raw_fields.pop("units", None)  # записи до отказа от количества мест (поле больше не извлекается)
        self.fields = IncidentFields.model_validate(raw_fields)
        self.part_suggestions: list[str] = json.loads(row["part_suggestions_json"])
        self.questions: list[str] = json.loads(row["questions_json"])
        self.processed_upto_message_id: int | None = row["processed_upto_message_id"]
        self.last_error = AiCallError.model_validate_json(row["last_error_json"]) if row["last_error_json"] else None
        self.model: str | None = row["model"]
        self.request_id: int | None = row["request_id"]
        self.created_at = datetime.fromisoformat(row["created_at"])
        self.updated_at = datetime.fromisoformat(row["updated_at"])


def insert_incident(conn: sqlite3.Connection, fields: IncidentFields, at: datetime) -> int:
    cur = conn.execute(
        "INSERT INTO incidents (status, processing, fields_json, created_at, updated_at) "
        "VALUES ('needs_clarification', 'pending', ?, ?, ?)",
        (fields.model_dump_json(), at.isoformat(), at.isoformat()),
    )
    assert cur.lastrowid is not None
    return int(cur.lastrowid)


def get_incident(conn: sqlite3.Connection, incident_id: int) -> IncidentRow | None:
    row = conn.execute("SELECT * FROM incidents WHERE id = ?", (incident_id,)).fetchone()
    return None if row is None else IncidentRow(row)


def list_incidents(conn: sqlite3.Connection, status: IncidentStatus | None = None) -> list[IncidentRow]:
    if status is None:
        rows = conn.execute("SELECT * FROM incidents ORDER BY id DESC").fetchall()
    else:
        rows = conn.execute("SELECT * FROM incidents WHERE status = ? ORDER BY id DESC", (status,)).fetchall()
    return [IncidentRow(r) for r in rows]


def update_incident(conn: sqlite3.Connection, incident_id: int, expected_version: int, at: datetime, **columns: Any) -> bool:
    """Условное обновление по версии; версия растёт. ``fields`` / списки / ошибка сериализуются здесь."""
    values: dict[str, Any] = {}
    for key, value in columns.items():
        if key == "fields":
            values["fields_json"] = value.model_dump_json()
        elif key in ("part_suggestions", "questions"):
            values[f"{key}_json"] = json.dumps(value, ensure_ascii=False)
        elif key == "last_error":
            values["last_error_json"] = value.model_dump_json() if value is not None else None
        else:
            values[key] = value
    assignments = ", ".join(f"{c} = :{c}" for c in values)
    sql = (
        f"UPDATE incidents SET {assignments}{', ' if assignments else ''}version = version + 1, updated_at = :updated_at "
        "WHERE id = :id AND version = :expected_version"
    )
    cur = conn.execute(sql, {**values, "updated_at": at.isoformat(), "id": incident_id, "expected_version": expected_version})
    return cur.rowcount == 1


def insert_message(
    conn: sqlite3.Connection,
    incident_id: int,
    role: IncidentMessageRole,
    text: str,
    at: datetime,
    operation_id: str | None = None,
) -> int:
    cur = conn.execute(
        "INSERT INTO incident_messages (incident_id, role, text, operation_id, created_at) VALUES (?, ?, ?, ?, ?)",
        (incident_id, role, text, operation_id, at.isoformat()),
    )
    assert cur.lastrowid is not None
    return int(cur.lastrowid)


def message_by_operation(conn: sqlite3.Connection, operation_id: str) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT id, incident_id, text FROM incident_messages WHERE operation_id = ?", (operation_id,)
    ).fetchone()


def list_messages(conn: sqlite3.Connection, incident_id: int) -> list[IncidentMessage]:
    rows = conn.execute(
        "SELECT * FROM incident_messages WHERE incident_id = ? ORDER BY id", (incident_id,)
    ).fetchall()
    return [
        IncidentMessage(
            id=r["id"],
            role=r["role"],
            text=r["text"],
            created_at=datetime.fromisoformat(r["created_at"]),
            operation_id=r["operation_id"],
        )
        for r in rows
    ]


def last_user_message_id(conn: sqlite3.Connection, incident_id: int) -> int | None:
    row = conn.execute(
        "SELECT MAX(id) AS id FROM incident_messages WHERE incident_id = ? AND role = 'user'", (incident_id,)
    ).fetchone()
    return None if row is None or row["id"] is None else int(row["id"])


def first_user_text(conn: sqlite3.Connection, incident_id: int) -> str | None:
    row = conn.execute(
        "SELECT text FROM incident_messages WHERE incident_id = ? AND role = 'user' ORDER BY id LIMIT 1", (incident_id,)
    ).fetchone()
    return None if row is None else str(row["text"])
