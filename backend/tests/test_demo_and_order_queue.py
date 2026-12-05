"""P1: расчёт → очередь (ARCHITECTURE §15.10) и сброс демо (§15.11). Временная БД, ``ROUTING_MODE=cache_only``,
часы сценария заданы явно (кроме проверки перестановки даты — там дата передаётся параметром)."""

from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.domain.models import Reference, RequestQueue, RequestRow
from app.main import create_app
from app.services import demo as demo_service
from app.storage.db import connection
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error
from tests.test_models import demo_inputs
from tests.test_plan_simulation import control_plan, create_sim
from tests.test_plans_api import iso, req
from tests.test_requests_api import new_request

ALL_STATES = ["open", "assigned", "in_transit", "delivered", "cancelled"]


@pytest.fixture
def p1_settings(tmp_path: Path) -> Settings:
    return Settings(db_path=tmp_path / "p1.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def api(p1_settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(p1_settings)) as c:
        yield c


def demo_order_id(client: TestClient) -> str:
    return str(next(o for o in client.get("/api/orders").json() if o["is_demo"])["id"])


def send(client: TestClient, order_id: str, status: int = 201) -> list[dict[str, Any]]:
    resp = client.post(f"/api/orders/{order_id}/requests")
    assert resp.status_code == status, resp.text
    rows = resp.json()
    for r in rows:
        RequestRow.model_validate(r)
    return list(rows)


def all_ids(client: TestClient) -> list[int]:
    resp = client.get("/api/requests", params={"state": ALL_STATES})
    return sorted(r["id"] for r in resp.json()["items"])


# ---------------------------------------------------------------------------
# Расчёт → очередь (§15.10)
# ---------------------------------------------------------------------------


def test_demo_order_to_queue(api: TestClient) -> None:
    order_id = demo_order_id(api)
    forward, ret = send(api, order_id)
    assert (forward["id"], ret["id"]) == (105, 106)
    assert (forward["origin_id"], forward["destination_id"]) == ("base", "pad-north")
    assert forward["cargo"] == {"name": "Датчики и комплектующие", "kind": "part", "units": 2, "weight_kg": 6,
                                "divisible": True}
    # Отсчёт — от часов сценария (момент создания заявки): готов 09:00 + 0 мин, срок 09:00 + 2 ч.
    assert (forward["created_at"], forward["ready_at"], forward["deadline_at"]) == (iso(9, 0), iso(9, 0), iso(11, 0))
    assert (forward["priority"], forward["reason"], forward["recipient_unit"]) == ("routine", None, None)
    assert (forward["causes_downtime"], forward["downtime_rate_rub_per_min"]) == (True, 10000)
    assert (forward["state"], forward["version"], forward["source_order_id"]) == ("open", 1, order_id)
    assert forward["provenance"]["kind"] == "synthetic" and forward["linked_forward_request_id"] is None
    assert (ret["origin_id"], ret["destination_id"]) == ("pad-north", "base")
    assert ret["cargo"] == {"name": "Проба нефти", "kind": "sample", "units": 1, "weight_kg": 3, "divisible": False}
    assert (ret["ready_at"], ret["deadline_at"]) == (iso(9, 40), iso(11, 0))  # срок — тот же момент
    assert ret["linked_forward_request_id"] == 105 and ret["source_order_id"] == order_id
    assert ret["deadline_delta_s"] == 7200

    # Повтор — 200 и те же заявки, дубликатов нет.
    again = send(api, order_id, status=200)
    assert [r["id"] for r in again] == [105, 106]
    assert all_ids(api) == [101, 102, 103, 104, 105, 106]
    # Заявки — обычные открытые заявки очереди.
    assert 105 in [r["id"] for r in api.get("/api/requests", params={"point_id": "pad-north"}).json()["items"]]
    # Даже после отмены отправленной заявки повтор ничего не создаёт.
    assert api.post("/api/requests/106/cancel", json={"expected_version": 1}).status_code == 200
    assert [r["state"] for r in send(api, order_id, status=200)] == ["open", "cancelled"]


def test_user_order_without_return_and_without_downtime(api: TestClient, reference: Reference) -> None:
    draft = demo_inputs(reference) | {"return_cargo": None, "downtime_applies": False, "downtime_rate_rub_per_min": None}
    draft["forward"] |= {"name": "Расходные материалы", "ready_after_min": 15}
    order = api.post("/api/orders", json={"draft": draft, "calculate": True})
    assert order.status_code == 201, order.text
    [row] = send(api, order.json()["id"])
    assert row["cargo"]["kind"] == "consumable" and row["provenance"]["kind"] == "user_input"
    assert row["ready_at"] == iso(9, 15)
    assert (row["causes_downtime"], row["downtime_rate_rub_per_min"]) == (False, None)


def test_draft_and_stale_orders_stay_drafts(api: TestClient, reference: Reference) -> None:
    assert_error(api.post("/api/orders/nope/requests"), 404, "not_found")
    draft = demo_inputs(reference)
    created = api.post("/api/orders", json={"draft": draft, "calculate": False}).json()
    err = assert_error(api.post(f"/api/orders/{created['id']}/requests"), 409, "conflict")
    assert "не выполнен" in err["message"]
    assert api.get(f"/api/orders/{created['id']}").json()["status"] == "draft"

    calc = api.post("/api/orders", json={"draft": draft, "calculate": True}).json()
    assert api.put(f"/api/orders/{calc['id']}", json={"draft": draft | {"deadline_h": 3}}).status_code == 200
    err = assert_error(api.post(f"/api/orders/{calc['id']}/requests"), 409, "conflict")
    assert "пересчитайте" in err["message"]
    assert all_ids(api) == [101, 102, 103, 104]


def test_ready_not_before_deadline_is_field_error(api: TestClient, reference: Reference) -> None:
    draft = demo_inputs(reference)
    draft["return_cargo"]["ready_after_min"] = 180  # срок — 2 ч
    order = api.post("/api/orders", json={"draft": draft, "calculate": True})
    assert order.status_code == 201, order.text
    err = assert_error(api.post(f"/api/orders/{order.json()['id']}/requests"), 422, "validation_error")
    assert [f["path"] for f in err["fields"]] == ["return_cargo.ready_after_min"]
    assert all_ids(api) == [101, 102, 103, 104]  # прямая заявка тоже не создана — одна транзакция


# ---------------------------------------------------------------------------
# Сброс демо (§15.11)
# ---------------------------------------------------------------------------


def test_reset_demo(api: TestClient, reference: Reference, p1_settings: Settings) -> None:
    plan = control_plan(api, reference)
    sim_id = create_sim(api, plan["id"])["id"]
    api.post(f"/api/simulations/{sim_id}/start")
    assert api.post("/api/requests", json=new_request()).json()["id"] == 105
    assert api.post("/api/requests/103/cancel", json={"expected_version": 1}).status_code == 200
    order_id = demo_order_id(api)
    send(api, order_id)
    scenario_id = api.get(f"/api/orders/{order_id}").json()["scenarios"][0]["id"]
    order_sim = api.post(f"/api/orders/{order_id}/simulation", json={"scenario_id": scenario_id}).json()["id"]

    resp = api.post("/api/demo/reset")
    assert resp.status_code == 200, resp.text
    queue = RequestQueue.model_validate(resp.json())
    assert [r.id for r in queue.items] == [101, 102, 104, 103]
    assert all(r.state == "open" and r.version == 1 and r.plan_id is None for r in queue.items)
    assert queue.clock.now_at == SCENARIO_CLOCK  # SCENARIO_CLOCK по-прежнему переопределяет часы
    assert all_ids(api) == [101, 102, 103, 104]
    assert api.get("/api/plans").json() == []
    assert_error(api.get(f"/api/simulations/{sim_id}"), 404, "not_found")
    with connection(p1_settings.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM sim_events WHERE simulation_id = ?", (sim_id,)).fetchone()[0] == 0
    # Расчёты и их симуляции не тронуты.
    assert api.get(f"/api/orders/{order_id}").status_code == 200
    assert api.get(f"/api/simulations/{order_sim}").status_code == 200
    # Номера снова с начала: следующая заявка — № 105, следующий план — № 1.
    assert api.post("/api/requests", json=new_request()).json()["id"] == 105
    assert control_plan(api, reference)["id"] == 1
    assert req(api, 101)["state"] == "assigned"
    # Повторная отправка расчёта снова создаёт заявки (прежние удалены сбросом).
    assert [r["id"] for r in send(api, order_id)] == [106, 107]


def test_reset_moves_clock_date_to_today(tmp_path: Path, reference: Reference) -> None:
    settings = Settings(db_path=tmp_path / "clock.db", routing_mode="cache_only",
                        scenario_clock=None)
    with TestClient(create_app(settings)):
        pass
    queue = demo_service.reset_demo(settings, reference, today=date(2026, 12, 7))
    assert queue.clock.now_at.isoformat() == "2026-12-07T09:00:00+09:00"
    first = next(r for r in queue.items if r.id == 101)
    assert first.created_at.isoformat() == "2026-12-07T08:40:00+09:00"
    assert first.deadline_at.isoformat() == "2026-12-07T09:45:00+09:00"
    with TestClient(create_app(settings)) as c:  # перезапуск не возвращает старую дату
        assert c.get("/api/clock").json()["now_at"] == "2026-12-07T09:00:00+09:00"
