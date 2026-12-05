"""Планы рейсов и связи «план — заявка — направление» в SQLite (ARCHITECTURE §11, §15.6, D20).

- ``immediate`` — транзакция ``BEGIN IMMEDIATE``: подтверждение и отмена плана берут блокировку записи сразу,
  поэтому два одновременных подтверждения выполняются по очереди; любое исключение откатывает всё.
- Связи активны (``active = 1``), пока план не отменён. Частичный уникальный индекс
  ``plan_requests_one_active`` не даёт двум активным планам удержать одну заявку.
- Снимок плана (``snapshot_json``) — ``PlanPreview`` на момент подтверждения.
- Моменты (``start_at``, ``created_at``, ``updated_at``, ``cancelled_at``) — ISO 8601 со смещением ``+09:00``.
"""

from collections.abc import Collection, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
import sqlite3

from app.domain.models import CargoDirection, Mode, PlanStatus, PlanVariantKind
from app.storage.db import connect


@contextmanager
def immediate(db_path: Path) -> Iterator[sqlite3.Connection]:
    """Соединение с транзакцией ``BEGIN IMMEDIATE``: коммит при успехе, откат при любом исключении."""
    conn = connect(db_path)
    conn.isolation_level = None  # транзакцией управляем сами
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        conn.execute("COMMIT")
    finally:
        conn.close()


@dataclass(frozen=True)
class PlanRow:
    id: int
    status: PlanStatus
    mode: Mode
    vehicle_id: str
    start_at: datetime
    chosen: PlanVariantKind
    lateness_accepted: bool
    idempotency_key: str | None
    request_hash: str | None
    fingerprint: str | None
    snapshot_json: str
    formula_version: str | None
    created_at: datetime
    updated_at: datetime
    cancelled_at: datetime | None


def _dt(value: str | None) -> datetime | None:
    return None if value is None else datetime.fromisoformat(value)


def _row(row: sqlite3.Row) -> PlanRow:
    created = _dt(row["created_at"])
    updated = _dt(row["updated_at"])
    start = _dt(row["start_at"])
    assert created is not None and updated is not None and start is not None
    return PlanRow(
        id=row["id"],
        status=row["status"],
        mode=row["mode"],
        vehicle_id=row["vehicle_id"],
        start_at=start,
        chosen=row["chosen"],
        lateness_accepted=bool(row["lateness_accepted"]),
        idempotency_key=row["idempotency_key"],
        request_hash=row["request_hash"],
        fingerprint=row["fingerprint"],
        snapshot_json=row["snapshot_json"],
        formula_version=row["formula_version"],
        created_at=created,
        updated_at=updated,
        cancelled_at=_dt(row["cancelled_at"]),
    )


def insert_plan(
    conn: sqlite3.Connection,
    *,
    mode: Mode,
    vehicle_id: str,
    start_at: datetime,
    chosen: PlanVariantKind,
    lateness_accepted: bool,
    idempotency_key: str,
    request_hash: str,
    fingerprint: str,
    snapshot_json: str,
    formula_version: str,
    created_at: datetime,
) -> int:
    """Вставить подтверждённый план; вернуть его номер."""
    cur = conn.execute(
        "INSERT INTO plans (status, mode, vehicle_id, start_at, chosen, lateness_accepted, idempotency_key, "
        "request_hash, fingerprint, snapshot_json, formula_version, created_at, updated_at, cancelled_at) "
        "VALUES ('confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        (
            mode, vehicle_id, start_at.isoformat(), chosen, int(lateness_accepted), idempotency_key, request_hash,
            fingerprint, snapshot_json, formula_version, created_at.isoformat(), created_at.isoformat(),
        ),
    )
    assert cur.lastrowid is not None
    return int(cur.lastrowid)


def insert_link(conn: sqlite3.Connection, plan_id: int, request_id: int, direction: CargoDirection) -> None:
    """Активная связь плана с заявкой. Заявка уже в другом активном плане — ``sqlite3.IntegrityError``."""
    conn.execute(
        "INSERT INTO plan_requests (plan_id, request_id, direction, active) VALUES (?, ?, ?, 1)",
        (plan_id, request_id, direction),
    )


def get(conn: sqlite3.Connection, plan_id: int) -> PlanRow | None:
    row = conn.execute("SELECT * FROM plans WHERE id = ?", (plan_id,)).fetchone()
    return None if row is None else _row(row)


def find_by_key(conn: sqlite3.Connection, idempotency_key: str) -> PlanRow | None:
    row = conn.execute("SELECT * FROM plans WHERE idempotency_key = ?", (idempotency_key,)).fetchone()
    return None if row is None else _row(row)


def list_plans(conn: sqlite3.Connection, statuses: Collection[PlanStatus] | None = None) -> list[PlanRow]:
    """Планы, новые первыми; ``statuses`` пусто или ``None`` — все."""
    if statuses:
        marks = ", ".join("?" for _ in statuses)
        rows = conn.execute(f"SELECT * FROM plans WHERE status IN ({marks}) ORDER BY id DESC", tuple(statuses))
    else:
        rows = conn.execute("SELECT * FROM plans ORDER BY id DESC")
    return [_row(r) for r in rows.fetchall()]


def links(conn: sqlite3.Connection, plan_id: int) -> dict[CargoDirection, int]:
    """Заявки плана по направлениям — и активные, и снятые отменой."""
    rows = conn.execute("SELECT direction, request_id FROM plan_requests WHERE plan_id = ?", (plan_id,)).fetchall()
    return {r["direction"]: int(r["request_id"]) for r in rows}


def deactivate_links(conn: sqlite3.Connection, plan_id: int) -> None:
    conn.execute("UPDATE plan_requests SET active = 0 WHERE plan_id = ?", (plan_id,))


def set_status(
    conn: sqlite3.Connection,
    plan_id: int,
    *,
    from_status: PlanStatus,
    to_status: PlanStatus,
    updated_at: datetime,
    cancelled_at: datetime | None = None,
) -> bool:
    """Условный переход статуса плана. ``False`` — план уже не в ``from_status``.

    Для симуляции плана (§15.7): ``confirmed → in_progress`` при запуске, ``in_progress → completed`` в конце.
    """
    cur = conn.execute(
        "UPDATE plans SET status = ?, updated_at = ?, cancelled_at = COALESCE(?, cancelled_at) "
        "WHERE id = ? AND status = ?",
        (
            to_status, updated_at.isoformat(), cancelled_at.isoformat() if cancelled_at else None, plan_id,
            from_status,
        ),
    )
    return cur.rowcount == 1


@dataclass(frozen=True)
class PlanSimulationBrief:
    id: str
    status: str
    updated_at: datetime | None


def simulation_brief(conn: sqlite3.Connection, plan_id: int) -> PlanSimulationBrief | None:
    """Симуляция плана (на план — не больше одной)."""
    row = conn.execute(
        "SELECT id, status, updated_at, created_at FROM simulations WHERE plan_id = ?", (plan_id,)
    ).fetchone()
    if row is None:
        return None
    return PlanSimulationBrief(id=row["id"], status=row["status"], updated_at=_dt(row["updated_at"] or row["created_at"]))
