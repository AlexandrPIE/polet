"""Подтверждение расчёта (запись в журнал) и выбранный маршрут дрона в сводках журнала.

Временная БД, сеть не используется. base → pad-north: прямая линия пересекает зону без связи, обход построен.
"""

from collections.abc import Iterator
import json
from pathlib import Path
import sqlite3
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.data.reference import point_by_id
from app.domain.models import DroneRouteRecord, OrderDetail, OrderSummary, PlanSummary, Reference
from app.main import create_app
from app.services import plans as plans_service
from app.services import resolve
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error
from tests.test_plans_api import confirm, confirm_body, preview, selection
from tests.test_scenarios import demo_inputs


@pytest.fixture
def api(tmp_path: Path) -> Iterator[TestClient]:
    settings = Settings(db_path=tmp_path / "confirm.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)
    with TestClient(create_app(settings)) as c:
        yield c


def draft(reference: Reference, **over: Any) -> dict[str, Any]:
    return demo_inputs(reference).model_dump(mode="json") | over


def create(api: TestClient, body: dict[str, Any], calculate: bool = True) -> dict[str, Any]:
    resp = api.post("/api/orders", json={"draft": body, "calculate": calculate})
    assert resp.status_code == 201, resp.text
    return OrderDetail.model_validate(resp.json()).model_dump(mode="json")


def summary(api: TestClient, order_id: str) -> OrderSummary:
    resp = api.get("/api/orders")
    assert resp.status_code == 200, resp.text
    [row] = [o for o in resp.json() if o["id"] == order_id]
    return OrderSummary.model_validate(row)


def test_calculate_does_not_confirm_and_confirm_marks_order(api: TestClient, reference: Reference) -> None:
    order = create(api, draft(reference, drone_route="detour"))
    assert order["status"] == "calculated"

    resp = api.post(f"/api/orders/{order['id']}/confirm")
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "confirmed"
    # Повторное подтверждение ничего не ломает.
    assert api.post(f"/api/orders/{order['id']}/confirm").json()["status"] == "confirmed"

    row = summary(api, order["id"])
    assert row.status == "confirmed"
    assert row.last_calculation is not None
    assert row.last_calculation.drone_route == DroneRouteRecord(route="detour", had_choice=True)


def test_recalculation_keeps_confirmation_only_for_same_inputs(api: TestClient, reference: Reference) -> None:
    body = draft(reference, drone_route="direct")
    order = create(api, body)
    api.post(f"/api/orders/{order['id']}/confirm")

    same = api.post(f"/api/orders/{order['id']}/calculate", json={"inputs": body})
    assert same.status_code == 200, same.text
    assert same.json()["status"] == "confirmed"

    changed = api.post(f"/api/orders/{order['id']}/calculate", json={"inputs": body | {"drone_route": "detour"}})
    assert changed.json()["status"] == "calculated"
    row = summary(api, order["id"])
    assert row.last_calculation is not None
    assert row.last_calculation.drone_route == DroneRouteRecord(route="detour", had_choice=True)


def test_confirm_requires_fresh_result(api: TestClient, reference: Reference) -> None:
    order = create(api, {"origin_id": "base"}, calculate=False)
    assert_error(api.post(f"/api/orders/{order['id']}/confirm"), 409, "conflict")

    calculated = create(api, draft(reference))
    # Черновик изменён без пересчёта — результат устарел.
    api.put(f"/api/orders/{calculated['id']}", json={"draft": draft(reference, deadline_h=3)})
    assert_error(api.post(f"/api/orders/{calculated['id']}/confirm"), 409, "conflict")

    assert_error(api.post("/api/orders/missing/confirm"), 404, "not_found")


def test_direct_route_chosen_over_detour_is_recorded(api: TestClient, reference: Reference) -> None:
    order = create(api, draft(reference, drone_route="direct"))
    row = summary(api, order["id"])
    assert row.last_calculation is not None
    assert row.last_calculation.drone_route == DroneRouteRecord(route="direct", had_choice=True)


def test_single_route_is_recorded_without_choice(api: TestClient, reference: Reference) -> None:
    # base → pad-west: прямая не задевает зону без связи — маршрут единственный, даже если в запросе «обход».
    order = create(api, draft(reference, destination_id="pad-west", drone_route="detour"))
    row = summary(api, order["id"])
    assert row.last_calculation is not None
    assert row.last_calculation.drone_route == DroneRouteRecord(route="direct", had_choice=False)


def test_plan_summary_has_chosen_drone_route(api: TestClient, reference: Reference) -> None:
    origin, destination = point_by_id(reference, "base"), point_by_id(reference, "pad-north")
    assert origin is not None and destination is not None
    sc = plans_service.default_scenario(reference, origin, destination, resolve.air_route_for(reference, origin, destination))
    assert sc.drone_route == "detour"
    prev = preview(api, selection(reference, scenario=sc.model_dump(mode="json")))
    plan = confirm(api, confirm_body(prev, accept_lateness=True))
    assert plan["drone_route"] == {"route": "detour", "had_choice": True}
    [row] = api.get("/api/plans").json()
    assert PlanSummary.model_validate(row).drone_route == DroneRouteRecord(route="detour", had_choice=True)


def test_old_snapshot_without_detour_records_direct_with_choice(
    api: TestClient, reference: Reference, tmp_path: Path
) -> None:
    # Снимок, сохранённый до появления обхода: в air_route нет detour — расчёт шёл по прямой, а выбор есть.
    order = create(api, draft(reference, drone_route="detour"))
    with sqlite3.connect(tmp_path / "confirm.db") as conn:
        [(raw,)] = conn.execute("SELECT result_json FROM scenarios WHERE order_id = ?", (order["id"],)).fetchall()
        data = json.loads(raw)
        data["resolved"]["air_route"].pop("detour", None)
        data["resolved"]["scenario"]["drone_route"] = "direct"
        conn.execute("UPDATE scenarios SET result_json = ? WHERE order_id = ?", (json.dumps(data), order["id"]))
    row = summary(api, order["id"])
    assert row.last_calculation is not None
    assert row.last_calculation.drone_route == DroneRouteRecord(route="direct", had_choice=True)
