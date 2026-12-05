"""Демо-архив рейсов (таблица ``flight_records``, ARCHITECTURE §16.1).

Запись — ``FlightRecord`` JSON. ``seed_key`` уникален: повторный старт не создаёт дубликатов.
"""

import sqlite3
from datetime import UTC, datetime

from app.domain.models import FlightRecord


def insert_if_absent(conn: sqlite3.Connection, record: FlightRecord, seed_key: str) -> bool:
    """Вставить запись архива, если записи с таким ``seed_key`` ещё нет. Вернуть, вставлена ли она."""
    cur = conn.execute(
        "INSERT OR IGNORE INTO flight_records(id, seed_key, code, departure_at, record_json, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            record.id,
            seed_key,
            record.code,
            record.departure_at.isoformat(),
            record.model_dump_json(),
            datetime.now(UTC).isoformat(),
        ),
    )
    return cur.rowcount > 0


def seed_keys(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute("SELECT seed_key FROM flight_records WHERE seed_key IS NOT NULL").fetchall()
    return {str(r["seed_key"]) for r in rows}


def list_all(conn: sqlite3.Connection) -> list[FlightRecord]:
    rows = conn.execute("SELECT record_json FROM flight_records ORDER BY departure_at DESC, id").fetchall()
    return [FlightRecord.model_validate_json(r["record_json"]) for r in rows]


def delete_seeded(conn: sqlite3.Connection) -> None:
    """Сброс демо: удалить записи демо-архива (они создаются заново от новых часов)."""
    conn.execute("DELETE FROM flight_records WHERE seed_key IS NOT NULL")
