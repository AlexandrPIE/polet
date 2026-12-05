"""Расчёты, сценарии, сводки симуляций и кэш дорожных маршрутов в SQLite (ARCHITECTURE §11).

Функции принимают открытое соединение (``db.connection``): транзакцию задаёт сервис. Модели контракта
здесь не собираются — репозиторий возвращает строки и разобранный JSON, сборкой занимается сервис.
Служебное время — ISO 8601 UTC строкой.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
import json
import sqlite3
from typing import Any


def utc_now() -> datetime:
    return datetime.now(UTC)


def iso(value: datetime) -> str:
    return value.isoformat()


def _dump(value: Any) -> str | None:
    return None if value is None else json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _load(value: str | None) -> Any:
    return None if value is None else json.loads(value)


# ---------------------------------------------------------------------------
# Расчёты
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class OrderRow:
    id: str
    seed_key: str | None
    title: str
    status: str
    created_at: datetime
    updated_at: datetime


def _order(row: sqlite3.Row) -> OrderRow:
    return OrderRow(
        id=row["id"],
        seed_key=row["seed_key"],
        title=row["title"] or "",
        status=row["status"],
        created_at=datetime.fromisoformat(row["created_at"]),
        updated_at=datetime.fromisoformat(row["updated_at"]),
    )


def insert_order(
    conn: sqlite3.Connection,
    order_id: str,
    title: str,
    status: str,
    now: datetime,
    seed_key: str | None = None,
) -> bool:
    """Вставить расчёт. С ``seed_key`` — ``ON CONFLICT(seed_key) DO NOTHING``; ``False`` — такой сид уже есть."""
    cur = conn.execute(
        "INSERT INTO orders(id, seed_key, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(seed_key) DO NOTHING",
        (order_id, seed_key, title, status, iso(now), iso(now)),
    )
    return cur.rowcount == 1


def get_order(conn: sqlite3.Connection, order_id: str) -> OrderRow | None:
    row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    return None if row is None else _order(row)


def get_order_by_seed(conn: sqlite3.Connection, seed_key: str) -> OrderRow | None:
    row = conn.execute("SELECT * FROM orders WHERE seed_key = ?", (seed_key,)).fetchone()
    return None if row is None else _order(row)


def list_orders(conn: sqlite3.Connection) -> list[OrderRow]:
    """Все расчёты, новые изменения первыми."""
    rows = conn.execute("SELECT * FROM orders ORDER BY updated_at DESC, created_at DESC, id").fetchall()
    return [_order(r) for r in rows]


def update_order(
    conn: sqlite3.Connection,
    order_id: str,
    now: datetime,
    *,
    title: str | None = None,
    status: str | None = None,
) -> None:
    """Обновить название и/или статус (``None`` — не менять) и время изменения."""
    conn.execute(
        "UPDATE orders SET title = COALESCE(?, title), status = COALESCE(?, status), updated_at = ? WHERE id = ?",
        (title, status, iso(now), order_id),
    )


def delete_order(conn: sqlite3.Connection, order_id: str) -> bool:
    """Удалить расчёт; сценарии, симуляции и события удаляются каскадом."""
    return conn.execute("DELETE FROM orders WHERE id = ?", (order_id,)).rowcount == 1


# ---------------------------------------------------------------------------
# Сценарии
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ScenarioRow:
    id: str
    order_id: str
    kind: str
    name: str
    inputs: dict[str, Any]
    """Текущие входы (черновик ``OrderDraft`` в виде JSON)."""
    result: dict[str, Any] | None
    """``CalculationResult`` в виде JSON; ``None`` — не рассчитан."""
    result_inputs: dict[str, Any] | None
    """``CalcInputs``, по которым получен ``result``."""
    formula_version: str | None
    calculated_at: datetime | None
    updated_at: datetime


def _scenario(row: sqlite3.Row) -> ScenarioRow:
    return ScenarioRow(
        id=row["id"],
        order_id=row["order_id"],
        kind=row["kind"],
        name=row["name"] or "",
        inputs=_load(row["inputs_json"]) or {},
        result=_load(row["result_json"]),
        result_inputs=_load(row["result_inputs_json"]),
        formula_version=row["formula_version"],
        calculated_at=None if row["calculated_at"] is None else datetime.fromisoformat(row["calculated_at"]),
        updated_at=datetime.fromisoformat(row["updated_at"]),
    )


_KIND_ORDER = "CASE kind WHEN 'base' THEN 0 WHEN 'cautious' THEN 1 ELSE 2 END"


def insert_scenario(
    conn: sqlite3.Connection,
    scenario_id: str,
    order_id: str,
    kind: str,
    name: str,
    inputs: dict[str, Any],
    now: datetime,
) -> bool:
    """Вставить сценарий без результата. ``False`` — сценарий этого вида у расчёта уже есть."""
    cur = conn.execute(
        "INSERT INTO scenarios(id, order_id, kind, name, inputs_json, updated_at) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(order_id, kind) DO NOTHING",
        (scenario_id, order_id, kind, name, _dump(inputs), iso(now)),
    )
    return cur.rowcount == 1


def list_scenarios(conn: sqlite3.Connection, order_id: str) -> list[ScenarioRow]:
    """Сценарии расчёта: базовый первым."""
    rows = conn.execute(
        f"SELECT * FROM scenarios WHERE order_id = ? ORDER BY {_KIND_ORDER}, updated_at", (order_id,)
    ).fetchall()
    return [_scenario(r) for r in rows]


def get_scenario(conn: sqlite3.Connection, order_id: str, scenario_id: str) -> ScenarioRow | None:
    row = conn.execute("SELECT * FROM scenarios WHERE order_id = ? AND id = ?", (order_id, scenario_id)).fetchone()
    return None if row is None else _scenario(row)


def get_scenario_by_kind(conn: sqlite3.Connection, order_id: str, kind: str) -> ScenarioRow | None:
    row = conn.execute("SELECT * FROM scenarios WHERE order_id = ? AND kind = ?", (order_id, kind)).fetchone()
    return None if row is None else _scenario(row)


def update_scenario_inputs(
    conn: sqlite3.Connection, scenario_id: str, inputs: dict[str, Any], now: datetime, name: str | None = None
) -> None:
    """Заменить входы (результат не трогается: его входы лежат в ``result_inputs_json``)."""
    conn.execute(
        "UPDATE scenarios SET inputs_json = ?, name = COALESCE(?, name), updated_at = ? WHERE id = ?",
        (_dump(inputs), name, iso(now), scenario_id),
    )


def save_scenario_result(
    conn: sqlite3.Connection,
    scenario_id: str,
    *,
    inputs: dict[str, Any],
    result: dict[str, Any],
    formula_version: str,
    calculated_at: datetime,
    now: datetime,
    name: str | None = None,
) -> None:
    """Сохранить входы, результат и входы результата одним обновлением."""
    conn.execute(
        "UPDATE scenarios SET inputs_json = ?, result_json = ?, result_inputs_json = ?, formula_version = ?, "
        "calculated_at = ?, name = COALESCE(?, name), updated_at = ? WHERE id = ?",
        (
            _dump(inputs),
            _dump(result),
            _dump(inputs),
            formula_version,
            iso(calculated_at),
            name,
            iso(now),
            scenario_id,
        ),
    )


# ---------------------------------------------------------------------------
# Симуляции — только чтение сводки для расчётов (операции симуляций — services/simulations.py)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SimulationBrief:
    id: str
    scenario_id: str | None
    plan_id: int | None
    status: str
    updated_at: datetime


def last_order_simulation(conn: sqlite3.Connection, order_id: str) -> SimulationBrief | None:
    row = conn.execute(
        "SELECT id, scenario_id, plan_id, status, updated_at, created_at FROM simulations WHERE order_id = ? "
        "ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 1",
        (order_id,),
    ).fetchone()
    if row is None:
        return None
    stamp = row["updated_at"] or row["created_at"]
    return SimulationBrief(
        id=row["id"],
        scenario_id=row["scenario_id"],
        plan_id=row["plan_id"],
        status=row["status"],
        updated_at=datetime.fromisoformat(stamp) if stamp else utc_now(),
    )


# ---------------------------------------------------------------------------
# Кэш дорожных маршрутов
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class RoadRouteRecord:
    """Строка ``road_routes``. ``geometry`` — GeoJSON LineString (dict) или ``None``."""

    origin_id: str
    destination_id: str
    status: str
    distance_m: float | None
    geometry: dict[str, Any] | None
    snap_origin_m: float | None
    snap_destination_m: float | None
    duration_s: float | None
    provider: str
    fetched_at: datetime | None

    def to_json(self) -> dict[str, Any]:
        return {
            "origin_id": self.origin_id,
            "destination_id": self.destination_id,
            "status": self.status,
            "distance_m": self.distance_m,
            "geometry": self.geometry,
            "snap_origin_m": self.snap_origin_m,
            "snap_destination_m": self.snap_destination_m,
            "duration_s": self.duration_s,
            "provider": self.provider,
            "fetched_at": None if self.fetched_at is None else iso(self.fetched_at),
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> "RoadRouteRecord":
        fetched = data.get("fetched_at")
        return cls(
            origin_id=str(data["origin_id"]),
            destination_id=str(data["destination_id"]),
            status=str(data["status"]),
            distance_m=data.get("distance_m"),
            geometry=data.get("geometry"),
            snap_origin_m=data.get("snap_origin_m"),
            snap_destination_m=data.get("snap_destination_m"),
            duration_s=data.get("duration_s"),
            provider=str(data.get("provider") or "osrm"),
            fetched_at=None if not fetched else datetime.fromisoformat(fetched),
        )


_ROAD_COLUMNS = (
    "origin_id, destination_id, status, distance_m, geometry_json, snap_origin_m, snap_destination_m, "
    "duration_s, provider, fetched_at"
)


def _road_values(r: RoadRouteRecord) -> tuple[Any, ...]:
    return (
        r.origin_id,
        r.destination_id,
        r.status,
        r.distance_m,
        _dump(r.geometry),
        r.snap_origin_m,
        r.snap_destination_m,
        r.duration_s,
        r.provider,
        None if r.fetched_at is None else iso(r.fetched_at),
    )


def get_road_route(conn: sqlite3.Connection, origin_id: str, destination_id: str) -> RoadRouteRecord | None:
    row = conn.execute(
        f"SELECT {_ROAD_COLUMNS} FROM road_routes WHERE origin_id = ? AND destination_id = ?",
        (origin_id, destination_id),
    ).fetchone()
    if row is None:
        return None
    return RoadRouteRecord(
        origin_id=row["origin_id"],
        destination_id=row["destination_id"],
        status=row["status"],
        distance_m=row["distance_m"],
        geometry=_load(row["geometry_json"]),
        snap_origin_m=row["snap_origin_m"],
        snap_destination_m=row["snap_destination_m"],
        duration_s=row["duration_s"],
        provider=row["provider"] or "osrm",
        fetched_at=None if row["fetched_at"] is None else datetime.fromisoformat(row["fetched_at"]),
    )


def upsert_road_route(conn: sqlite3.Connection, record: RoadRouteRecord) -> None:
    """Записать маршрут, заменив прежний (свежий ответ OSRM)."""
    conn.execute(f"INSERT OR REPLACE INTO road_routes({_ROAD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", _road_values(record))


def insert_road_routes_if_absent(conn: sqlite3.Connection, records: list[RoadRouteRecord]) -> int:
    """Загрузить снимок: ``INSERT OR IGNORE``, уже сохранённые пары не трогаются. Вернуть число вставленных."""
    before = conn.total_changes
    conn.executemany(
        f"INSERT OR IGNORE INTO road_routes({_ROAD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [_road_values(r) for r in records],
    )
    return conn.total_changes - before
