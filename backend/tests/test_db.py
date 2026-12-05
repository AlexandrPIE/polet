"""Схема SQLite §11."""

from pathlib import Path
import sqlite3

import pytest

from app.storage.db import SchemaVersionError, connection, init_db, table_names


def test_init_creates_tables_idempotently(tmp_path: Path) -> None:
    db = tmp_path / "nested" / "polet.db"
    init_db(db)
    init_db(db)
    assert set(table_names(db)) >= {
        "orders", "scenarios", "simulations", "sim_events", "road_routes", "meta", "requests", "plans", "plan_requests"
    }
    with connection(db) as conn:
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
        assert conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()[0] == "2"


def test_seed_key_unique_and_cascade(tmp_path: Path) -> None:
    db = tmp_path / "polet.db"
    init_db(db)
    with connection(db) as conn:
        conn.execute("INSERT INTO orders(id, seed_key, title, status) VALUES ('o1', 'demo-1', 'Демо', 'draft')")
        conn.execute("INSERT INTO orders(id, seed_key, title, status) VALUES ('o2', 'demo-1', 'Дубль', 'draft') ON CONFLICT(seed_key) DO NOTHING")
        conn.execute("INSERT INTO scenarios(id, order_id, kind, name) VALUES ('s1', 'o1', 'base', 'Базовый')")
        conn.execute("INSERT INTO simulations(id, order_id, scenario_id, status) VALUES ('m1', 'o1', 's1', 'created')")
        conn.execute("INSERT INTO sim_events(simulation_id, seq, type, visible, late) VALUES ('m1', 1, 'simulation_started', 1, 0)")
    with connection(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0] == 1
        conn.execute("DELETE FROM orders WHERE id = 'o1'")
    with connection(db) as conn:
        for table in ("scenarios", "simulations", "sim_events"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_old_schema_version_stops_startup(tmp_path: Path) -> None:
    db = tmp_path / "polet.db"
    init_db(db)
    with connection(db) as conn:
        conn.execute("UPDATE meta SET value = '1' WHERE key = 'schema_version'")
    with pytest.raises(SchemaVersionError, match=r"версии 1[\s\S]*нужна версия 2[\s\S]*удалите файл"):
        init_db(db)


def _request_row(**over: object) -> dict[str, object]:
    row: dict[str, object] = {
        "origin_id": "base", "destination_id": "pad-north", "cargo_name": "Датчик", "cargo_kind": "part", "units": 1,
        "weight_kg": 4.0, "divisible": 0, "created_at": "2026-12-05T08:40:00+09:00", "ready_at": "2026-12-05T09:00:00+09:00",
        "deadline_at": "2026-12-05T09:45:00+09:00", "priority": "emergency", "causes_downtime": 1, "state": "open",
        "provenance_kind": "synthetic", "updated_at": "2026-12-05T09:00:00+09:00",
    }
    return row | over


def _insert_request(conn: sqlite3.Connection, **over: object) -> int:
    row = _request_row(**over)
    cur = conn.execute(f"INSERT INTO requests ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})", list(row.values()))
    assert cur.lastrowid is not None
    return cur.lastrowid


def test_one_active_plan_link_per_request(tmp_path: Path) -> None:
    """D20: частичный уникальный индекс не даёт двум активным планам удержать одну заявку."""
    db = tmp_path / "polet.db"
    init_db(db)
    with connection(db) as conn:
        rid = _insert_request(conn)
        for pid in (1, 2):
            conn.execute(
                "INSERT INTO plans(id, status, mode, vehicle_id, start_at, chosen) "
                "VALUES (?, 'confirmed', 'drone', 'drone-5', '2026-12-05T09:00:00+09:00', 'empty')",
                (pid,),
            )
        conn.execute("INSERT INTO plan_requests(plan_id, request_id, direction) VALUES (1, ?, 'forward')", (rid,))
    with pytest.raises(sqlite3.IntegrityError):
        with connection(db) as conn:
            conn.execute("INSERT INTO plan_requests(plan_id, request_id, direction) VALUES (2, ?, 'return')", (rid,))
    with connection(db) as conn:
        conn.execute("UPDATE plan_requests SET active = 0 WHERE plan_id = 1")
        conn.execute("INSERT INTO plan_requests(plan_id, request_id, direction) VALUES (2, ?, 'forward')", (rid,))
        assert conn.execute("SELECT COUNT(*) FROM plan_requests WHERE request_id = ?", (rid,)).fetchone()[0] == 2


def test_request_constraints_and_ids(tmp_path: Path) -> None:
    db = tmp_path / "polet.db"
    init_db(db)
    with connection(db) as conn:
        assert _insert_request(conn, id=104, seed_key="demo-104") == 104
        assert _insert_request(conn) == 105  # следующая после сидов
    for bad in ({"destination_id": "base"}, {"units": 0}, {"weight_kg": 0}, {"state": "lost"},
                {"causes_downtime": 0, "downtime_rate_rub_per_min": 5.0}):
        with pytest.raises(sqlite3.IntegrityError):
            with connection(db) as conn:
                _insert_request(conn, **bad)


def test_simulation_source_is_order_or_plan(tmp_path: Path) -> None:
    db = tmp_path / "polet.db"
    init_db(db)
    with connection(db) as conn:
        conn.execute(
            "INSERT INTO plans(id, status, mode, vehicle_id, start_at, chosen) "
            "VALUES (1, 'confirmed', 'drone', 'drone-5', '2026-12-05T09:00:00+09:00', 'empty')"
        )
        conn.execute("INSERT INTO simulations(id, plan_id, status) VALUES ('m1', 1, 'created')")
    for sql in (
        "INSERT INTO simulations(id, status) VALUES ('m2', 'created')",
        "INSERT INTO simulations(id, plan_id, status) VALUES ('m3', 1, 'created')",  # одна симуляция на план
    ):
        with pytest.raises(sqlite3.IntegrityError):
            with connection(db) as conn:
                conn.execute(sql)
