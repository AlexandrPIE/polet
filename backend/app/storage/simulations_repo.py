"""Симуляции и журнал событий в SQLite (ARCHITECTURE §11, таблицы ``simulations`` и ``sim_events``).

Функции принимают открытое соединение: транзакцию задаёт сервис (``services/simulations.py``).
Служебное время — ISO 8601 UTC строкой.
"""

from dataclasses import dataclass
from datetime import datetime
import json
import sqlite3
from typing import Any


def _iso(value: datetime) -> str:
    return value.isoformat()


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


@dataclass(frozen=True)
class SimulationRecord:
    """Строка ``simulations``. ``state`` — разобранный ``state_json`` (``domain.simulation.SimState``)."""

    id: str
    order_id: str | None
    scenario_id: str | None
    plan_id: int | None
    status: str
    speedup: int
    state: dict[str, Any]
    created_at: datetime
    updated_at: datetime


def _record(row: sqlite3.Row) -> SimulationRecord:
    created = datetime.fromisoformat(row["created_at"])
    return SimulationRecord(
        id=row["id"],
        order_id=row["order_id"],
        scenario_id=row["scenario_id"],
        plan_id=row["plan_id"],
        status=row["status"],
        speedup=int(row["speedup"]),
        state=json.loads(row["state_json"]),
        created_at=created,
        updated_at=datetime.fromisoformat(row["updated_at"]) if row["updated_at"] else created,
    )


def insert_simulation(
    conn: sqlite3.Connection,
    sim_id: str,
    *,
    order_id: str | None,
    scenario_id: str | None,
    plan_id: int | None,
    status: str,
    speedup: int,
    state: dict[str, Any],
    now: datetime,
) -> None:
    conn.execute(
        "INSERT INTO simulations(id, order_id, scenario_id, plan_id, status, speedup, state_json, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (sim_id, order_id, scenario_id, plan_id, status, speedup, _dump(state), _iso(now), _iso(now)),
    )


def get_simulation(conn: sqlite3.Connection, sim_id: str) -> SimulationRecord | None:
    row = conn.execute("SELECT * FROM simulations WHERE id = ?", (sim_id,)).fetchone()
    return None if row is None else _record(row)


def get_simulation_by_plan(conn: sqlite3.Connection, plan_id: int) -> SimulationRecord | None:
    """Симуляция плана (на план — не больше одной, уникальный индекс)."""
    row = conn.execute("SELECT * FROM simulations WHERE plan_id = ?", (plan_id,)).fetchone()
    return None if row is None else _record(row)


def list_ids_by_status(conn: sqlite3.Connection, statuses: tuple[str, ...]) -> list[str]:
    marks = ", ".join("?" for _ in statuses)
    rows = conn.execute(f"SELECT id FROM simulations WHERE status IN ({marks}) ORDER BY created_at, id", statuses)
    return [r["id"] for r in rows.fetchall()]


def list_plan_ids_by_status(conn: sqlite3.Connection, statuses: tuple[str, ...]) -> list[str]:
    """Симуляции планов в заданных статусах."""
    marks = ", ".join("?" for _ in statuses)
    rows = conn.execute(
        f"SELECT id FROM simulations WHERE plan_id IS NOT NULL AND status IN ({marks}) ORDER BY created_at, id", statuses
    )
    return [r["id"] for r in rows.fetchall()]


def delete_simulation(conn: sqlite3.Connection, sim_id: str) -> None:
    """Удалить симуляцию; журнал удаляется каскадно (``sim_events`` ON DELETE CASCADE)."""
    conn.execute("DELETE FROM sim_events WHERE simulation_id = ?", (sim_id,))
    conn.execute("DELETE FROM simulations WHERE id = ?", (sim_id,))


def update_simulation(
    conn: sqlite3.Connection, sim_id: str, *, status: str, speedup: int, state: dict[str, Any], now: datetime
) -> None:
    conn.execute(
        "UPDATE simulations SET status = ?, speedup = ?, state_json = ?, updated_at = ? WHERE id = ?",
        (status, speedup, _dump(state), _iso(now), sim_id),
    )


def set_status(conn: sqlite3.Connection, sim_id: str, status: str, now: datetime) -> None:
    """Сменить только статус (без состояния) — запасной путь, когда ``state_json`` не читается."""
    conn.execute("UPDATE simulations SET status = ?, updated_at = ? WHERE id = ?", (status, _iso(now), sim_id))


# ---------------------------------------------------------------------------
# Журнал
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EventRecord:
    seq: int
    wall_time: datetime
    model_time_s: float
    type: str
    message: str
    payload: dict[str, Any]
    visible: bool
    late: bool


def _event(row: sqlite3.Row) -> EventRecord:
    return EventRecord(
        seq=row["seq"],
        wall_time=datetime.fromisoformat(row["wall_time"]),
        model_time_s=row["model_time_s"],
        type=row["type"],
        message=row["message"],
        payload=json.loads(row["payload_json"]) if row["payload_json"] else {},
        visible=bool(row["visible"]),
        late=bool(row["late"]),
    )


def insert_event(
    conn: sqlite3.Connection,
    sim_id: str,
    *,
    seq: int,
    wall_time: datetime,
    model_time_s: float,
    type: str,
    message: str,
    payload: dict[str, Any],
    visible: bool,
    late: bool = False,
) -> None:
    conn.execute(
        "INSERT INTO sim_events(simulation_id, seq, wall_time, model_time_s, type, message, payload_json, visible, late) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (sim_id, seq, _iso(wall_time), model_time_s, type, message, _dump(payload), int(visible), int(late)),
    )


def reveal_events(conn: sqlite3.Connection, sim_id: str, seqs: list[int]) -> list[EventRecord]:
    """Сделать скрытые события видимыми с пометкой ``late``; вернуть их по возрастанию ``seq``."""
    if not seqs:
        return []
    marks = ", ".join("?" for _ in seqs)
    conn.execute(
        f"UPDATE sim_events SET visible = 1, late = 1 WHERE simulation_id = ? AND visible = 0 AND seq IN ({marks})",
        (sim_id, *seqs),
    )
    rows = conn.execute(
        f"SELECT * FROM sim_events WHERE simulation_id = ? AND seq IN ({marks}) ORDER BY seq", (sim_id, *seqs)
    ).fetchall()
    return [_event(r) for r in rows]


def list_events(conn: sqlite3.Connection, sim_id: str, *, visible_only: bool = True) -> list[EventRecord]:
    sql = "SELECT * FROM sim_events WHERE simulation_id = ?"
    if visible_only:
        sql += " AND visible = 1"
    rows = conn.execute(sql + " ORDER BY seq", (sim_id,)).fetchall()
    return [_event(r) for r in rows]
