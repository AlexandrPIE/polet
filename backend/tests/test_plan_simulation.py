"""Симуляция плана рейса и состояния заявок (ARCHITECTURE §10, §15.7; дополнение §6, строка 12).

Временная БД, ``ROUTING_MODE=cache_only``, часы сценария 09:00+09:00 заданы явно. Настенное время — подставное
(``services.simulations.utc_now``), без ``sleep``. Ускорение ×300: модельная секунда = 1/300 настенной.
"""

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.domain.models import PlanDetail, SimEvent, SimulationView
from app.main import create_app
from app.services import plan_simulation
from app.services import simulations as sims
from app.storage.db import connection
from app.storage.simulations_repo import SimulationRecord
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error
from tests.test_plans_api import confirm, confirm_body, iso, patch, preview, req, selection
from tests.test_requests_api import new_request
from tests.test_simulation import T0, FakeClock

SPEEDUP = 300


@pytest.fixture
def plan_settings(tmp_path: Path) -> Settings:
    return Settings(db_path=tmp_path / "plan-sim.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    c = FakeClock()
    monkeypatch.setattr(sims, "utc_now", c)
    return c


@pytest.fixture
def api(plan_settings: Settings, clock: FakeClock) -> Iterator[TestClient]:
    with TestClient(create_app(plan_settings)) as c:
        yield c


# ---------------------------------------------------------------------------
# Помощники
# ---------------------------------------------------------------------------


def control_plan(client: TestClient, reference: Any, ret: dict[str, Any] | None = None, **over: Any) -> dict[str, Any]:
    """Подтверждённый контрольный план §15.8: 101 туда, 102 обратно, ``drone-5``, старт 09:00."""
    return confirm(client, confirm_body(preview(client, selection(reference, ret=ret, **over))))


def create_sim(client: TestClient, plan_id: int, speedup: int = SPEEDUP, status: int = 201) -> dict[str, Any]:
    resp = client.post(f"/api/plans/{plan_id}/simulation", json={"speedup": speedup})
    assert resp.status_code == status, resp.text
    SimulationView.model_validate(resp.json())
    return resp.json()


def goto(clock: FakeClock, model_s: float, started_at: Any = T0) -> None:
    """Настенное время, при котором модельное время симуляции (запущенной в ``started_at``) равно ``model_s``
    (с запасом 0,01 модельной секунды: границы фаз — дробные, а настенное время округляется до микросекунды)."""
    clock.now = started_at + timedelta(seconds=(model_s + 0.01) / SPEEDUP)


def view(client: TestClient, sim_id: str) -> dict[str, Any]:
    resp = client.get(f"/api/simulations/{sim_id}")
    assert resp.status_code == 200, resp.text
    return resp.json()


def states(v: dict[str, Any]) -> dict[int, str]:
    return {r["id"]: r["state"] for r in v["requests"]}


def plan_status(client: TestClient, plan_id: int) -> str:
    resp = client.get(f"/api/plans/{plan_id}")
    assert resp.status_code == 200, resp.text
    return str(resp.json()["status"])


def chosen_cycles(plan: dict[str, Any]) -> list[dict[str, Any]]:
    variant = plan["preview"]["variants"]["with_return" if plan["chosen"] == "with_return" else "empty"]
    return list(variant["result"]["vehicles"][plan["mode"]]["cycles"])


def phase(cycles: list[dict[str, Any]], kind: str, nth: int = 0) -> dict[str, Any]:
    found = [p for c in cycles for p in c["phases"] if p["kind"] == kind]
    return found[nth]


def all_states(client: TestClient) -> dict[int, str]:
    resp = client.get("/api/requests", params={"state": ["open", "assigned", "in_transit", "delivered", "cancelled"]})
    assert resp.status_code == 200, resp.text
    return {r["id"]: r["state"] for r in resp.json()["items"]}


# ---------------------------------------------------------------------------
# Создание
# ---------------------------------------------------------------------------


def test_create_plan_simulation(api: TestClient, reference: Any) -> None:
    plan = control_plan(api, reference)
    v = create_sim(api, plan["id"])
    assert (v["plan_id"], v["order_id"], v["scenario_id"]) == (plan["id"], None, None)
    assert (v["mode"], v["vehicle_id"], v["status"]) == ("drone", "drone-5", "created")
    assert v["start_at"] == iso(9, 0) and v["clock"]["speedup"] == SPEEDUP and v["cycles_count"] == 1
    assert v["route_geometry"] == v["air_route"]["geometry"]
    assert v["requests"] == [
        {"id": 101, "direction": "forward", "state": "assigned"},
        {"id": 102, "direction": "return", "state": "assigned"},
    ]
    assert v["events"] == [] and v["telemetry"]["flight_status"] == "planned"
    assert v["clock"]["model_end_s"] == pytest.approx(chosen_cycles(plan)[-1]["phases"][-1]["end_s"])
    # Одна симуляция на план: повтор — 200 и та же симуляция, ускорение из тела не применяется.
    again = create_sim(api, plan["id"], speedup=60, status=200)
    assert again["id"] == v["id"] and again["clock"]["speedup"] == SPEEDUP
    summary = api.get(f"/api/plans/{plan['id']}").json()["simulation"]
    assert summary["id"] == v["id"] and summary["plan_id"] == plan["id"] and summary["status"] == "created"
    # Создание симуляции план не начинает: статус и заявки не меняются.
    assert plan_status(api, plan["id"]) == "confirmed" and req(api, 101)["version"] == 2


def test_create_errors(api: TestClient, reference: Any) -> None:
    assert_error(api.post("/api/plans/99/simulation", json={"speedup": 60}), 404, "not_found")
    err = assert_error(api.post("/api/plans/1/simulation", json={"speedup": 45}), 422, "validation_error")
    assert err["fields"][0]["path"] == "speedup"
    plan = control_plan(api, reference)
    assert api.post(f"/api/plans/{plan['id']}/cancel").status_code == 200
    err = assert_error(api.post(f"/api/plans/{plan['id']}/simulation", json={}), 409, "conflict")
    assert "отменён" in err["message"]


# ---------------------------------------------------------------------------
# Контрольный план: состояния по событиям (§15.7)
# ---------------------------------------------------------------------------


def test_control_plan_request_states(api: TestClient, reference: Any, clock: FakeClock) -> None:
    plan = control_plan(api, reference)
    cycles = chosen_cycles(plan)
    outbound = phase(cycles, "outbound")["start_s"]
    delivered = phase(cycles, "unload")["end_s"]
    loaded = phase(cycles, "load")["end_s"]
    handed = phase(cycles, "handover")["end_s"]
    end = cycles[-1]["phases"][-1]["end_s"]
    # Контрольные моменты §15.8: датчик передан 09:30, погрузка 09:40–09:43, пробы переданы 10:03, свободен 10:05.
    assert (outbound, delivered, loaded, handed, end) == pytest.approx((300, 1800, 2580, 3780, 3900), abs=0.01)

    sim_id = create_sim(api, plan["id"])["id"]
    v = api.post(f"/api/simulations/{sim_id}/start").json()
    assert v["status"] == "running"
    assert states(v) == {101: "assigned", 102: "assigned"}
    assert plan_status(api, plan["id"]) == "in_progress"
    assert_error(api.post(f"/api/plans/{plan['id']}/cancel"), 409, "plan_already_started")

    goto(clock, outbound - 1)
    assert states(view(api, sim_id)) == {101: "assigned", 102: "assigned"}
    goto(clock, outbound)
    assert states(view(api, sim_id)) == {101: "in_transit", 102: "assigned"}

    goto(clock, delivered - 1)
    assert states(view(api, sim_id)) == {101: "in_transit", 102: "assigned"}
    goto(clock, delivered)
    v = view(api, sim_id)
    assert states(v) == {101: "delivered", 102: "assigned"}  # датчик передан — пробы ещё «Назначена»
    fd = next(e for e in v["events"] if e["type"] == "forward_delivered")
    assert fd["payload"]["at"].startswith("2026-12-05T09:30:00")

    goto(clock, loaded - 1)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "assigned"}  # ожидание и погрузка
    goto(clock, loaded)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "in_transit"}

    goto(clock, handed - 1)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "in_transit"}
    goto(clock, handed)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "delivered"}
    assert plan_status(api, plan["id"]) == "in_progress"  # обслуживание после передачи

    goto(clock, end)
    v = view(api, sim_id)
    assert v["status"] == "completed" and v["events"][-1]["type"] == "flight_completed"
    detail = PlanDetail.model_validate(api.get(f"/api/plans/{plan['id']}").json())
    assert detail.status == "completed" and detail.simulation is not None and detail.simulation.status == "completed"
    assert (detail.forward.state, detail.return_request and detail.return_request.state) == ("delivered", "delivered")
    # Версия растёт при каждой смене состояния: open 1 → assigned 2 → in_transit 3 → delivered 4.
    assert (req(api, 101)["version"], req(api, 102)["version"]) == (4, 4)
    assert req(api, 101)["plan_id"] == plan["id"] and req(api, 101)["deadline_delta_s"] is None
    # Очередь: доставленные — после открытых; 103 и 104 не тронуты.
    assert all_states(api) == {101: "delivered", 102: "delivered", 103: "open", 104: "open"}
    err = assert_error(api.post(f"/api/plans/{plan['id']}/cancel"), 409, "plan_already_started")
    assert "завершён" in err["message"]
    # Дальнейшие опросы ничего не меняют.
    clock.tick(1000)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "delivered"}
    assert req(api, 101)["version"] == 4


def test_queue_and_plans_advance_without_polling_simulation(api: TestClient, reference: Any, clock: FakeClock) -> None:
    """Очередь и планы отражают ход симуляции, даже если клиент не опрашивает ``/simulations/{id}``."""
    plan = control_plan(api, reference)
    sim_id = create_sim(api, plan["id"])["id"]
    api.post(f"/api/simulations/{sim_id}/start")
    goto(clock, 1800)
    assert all_states(api)[101] == "delivered"
    assert req(api, 102)["state"] == "assigned"
    goto(clock, 2600)
    assert req(api, 102)["state"] == "in_transit"
    goto(clock, 4000)
    assert [p["status"] for p in api.get("/api/plans").json()] == ["completed"]
    assert req(api, 102)["state"] == "delivered"
    # Журнал симуляции содержит события, порождённые при чтении очереди, ровно по одному разу.
    v = view(api, sim_id)
    assert v["status"] == "completed"
    seqs = [e["seq"] for e in v["events"]]
    assert seqs == sorted(set(seqs))
    assert [e["type"] for e in v["events"]].count("forward_delivered") == 1


def test_link_loss_defers_transitions(api: TestClient, reference: Any, clock: FakeClock,
                                      monkeypatch: pytest.MonkeyPatch) -> None:
    applied: list[tuple[int, str, bool]] = []

    def recording(conn: Any, record: SimulationRecord, event: SimEvent) -> None:
        applied.append((event.seq, event.type, event.late))
        plan_simulation.apply_event(conn, record, event)

    monkeypatch.setattr(sims, "_HOOKS", {"plan": sims.SimulationHooks(
        on_visible=recording, requests_view=plan_simulation.requests_for_view)})

    plan = control_plan(api, reference)
    sim_id = create_sim(api, plan["id"])["id"]
    api.post(f"/api/simulations/{sim_id}/start")
    goto(clock, 900)  # полёт туда
    assert states(view(api, sim_id)) == {101: "in_transit", 102: "assigned"}
    v = api.post(f"/api/simulations/{sim_id}/connection", json={"state": "lost"}).json()
    assert v["link"]["state"] == "lost"
    version_101 = req(api, 101)["version"]

    goto(clock, 2700)  # датчик передан (1800), пробы погружены (2580) — но оператор об этом не знает
    v = view(api, sim_id)
    assert v["clock"]["model_time_s"] == pytest.approx(2700, abs=0.1) and v["telemetry"]["stale"]
    assert states(v) == {101: "in_transit", 102: "assigned"}
    assert all_states(api)[101] == "in_transit"  # чтение очереди тоже не раскрывает скрытые события
    assert req(api, 101)["version"] == version_101
    n = len(applied)

    v = api.post(f"/api/simulations/{sim_id}/connection", json={"state": "online"}).json()
    assert states(v) == {101: "delivered", 102: "in_transit"}
    late = applied[n:-1]
    assert applied[-1][1] == "link_restored"
    assert all(is_late for _, _, is_late in late)
    assert [s for s, _, _ in late] == sorted(s for s, _, _ in late)  # по порядку возникновения
    types = [t for _, t, _ in late]
    assert types.index("forward_delivered") < types.index("return_loaded")
    assert req(api, 101)["version"] == version_101 + 1

    goto(clock, 4000)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "delivered"}
    assert plan_status(api, plan["id"]) == "completed"
    seqs = [s for s, _, _ in applied]
    assert len(seqs) == len(set(seqs))  # каждое событие применено один раз


def test_link_lost_before_departure(api: TestClient, reference: Any, clock: FakeClock) -> None:
    plan = control_plan(api, reference)
    sim_id = create_sim(api, plan["id"])["id"]
    api.post(f"/api/simulations/{sim_id}/start")
    goto(clock, 100)
    api.post(f"/api/simulations/{sim_id}/connection", json={"state": "lost"})
    goto(clock, 2000)
    assert states(view(api, sim_id)) == {101: "assigned", 102: "assigned"}
    v = api.post(f"/api/simulations/{sim_id}/connection", json={"state": "online"}).json()
    assert states(v) == {101: "delivered", 102: "assigned"}
    assert req(api, 101)["version"] == 4  # assigned → in_transit → delivered по порядку


# ---------------------------------------------------------------------------
# Повторный запуск, перезапуск сервера
# ---------------------------------------------------------------------------


def test_restart_returns_requests_to_assigned(api: TestClient, reference: Any, clock: FakeClock) -> None:
    plan = control_plan(api, reference)
    sim_id = create_sim(api, plan["id"])["id"]
    api.post(f"/api/simulations/{sim_id}/start")
    goto(clock, 4000)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "delivered"}
    assert plan_status(api, plan["id"]) == "completed"

    restart_at = clock.now
    v = api.post(f"/api/simulations/{sim_id}/restart").json()
    assert v["status"] == "running" and v["clock"]["model_time_s"] == 0
    assert states(v) == {101: "assigned", 102: "assigned"}
    assert any(e["type"] == "simulation_restarted" for e in v["events"])
    assert plan_status(api, plan["id"]) == "in_progress"
    assert (req(api, 101)["version"], req(api, 102)["version"]) == (5, 5)
    assert_error(api.post(f"/api/plans/{plan['id']}/cancel"), 409, "plan_already_started")

    goto(clock, 1800, restart_at)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "assigned"}
    # Повторный запуск посреди рейса при потерянной связи: скрытые события прежнего прохода не применяются.
    api.post(f"/api/simulations/{sim_id}/connection", json={"state": "lost"})
    goto(clock, 3000, restart_at)
    second = clock.now
    v = api.post(f"/api/simulations/{sim_id}/restart").json()
    assert states(v) == {101: "assigned", 102: "assigned"} and v["link"]["state"] == "online"
    goto(clock, 4000, second)
    assert states(view(api, sim_id)) == {101: "delivered", 102: "delivered"}
    assert plan_status(api, plan["id"]) == "completed"


def test_states_survive_server_restart(plan_settings: Settings, reference: Any, clock: FakeClock) -> None:
    with TestClient(create_app(plan_settings)) as c:
        plan = control_plan(c, reference)
        sim_id = create_sim(c, plan["id"])["id"]
        c.post(f"/api/simulations/{sim_id}/start")
        goto(clock, 2000)
        assert states(view(c, sim_id)) == {101: "delivered", 102: "assigned"}
        versions = (req(c, 101)["version"], req(c, 102)["version"])
    clock.tick(3600)  # сервер не работал
    with TestClient(create_app(plan_settings)) as c:
        v = view(c, sim_id)
        assert v["status"] == "stopped" and v["events"][-1]["payload"] == {"reason": "server_restart"}
        assert states(v) == {101: "delivered", 102: "assigned"}  # ничего не откатилось
        assert (req(c, 101)["version"], req(c, 102)["version"]) == versions
        assert plan_status(c, plan["id"]) == "in_progress"
        assert_error(c.post(f"/api/plans/{plan['id']}/cancel"), 409, "plan_already_started")
        restart_at = clock.now
        v = c.post(f"/api/simulations/{sim_id}/restart").json()
        assert v["status"] == "running" and states(v) == {101: "assigned", 102: "assigned"}
        goto(clock, 4000, restart_at)
        assert states(view(c, sim_id)) == {101: "delivered", 102: "delivered"}
        assert plan_status(c, plan["id"]) == "completed"


# ---------------------------------------------------------------------------
# Другие планы: порожний возврат, несколько циклов, другой транспорт
# ---------------------------------------------------------------------------


def test_empty_return_plan(api: TestClient, reference: Any, clock: FakeClock) -> None:
    plan = control_plan(api, reference, ret={"kind": "empty"})
    assert plan["chosen"] == "empty"
    v = create_sim(api, plan["id"])
    assert v["requests"] == [{"id": 101, "direction": "forward", "state": "assigned"}]
    api.post(f"/api/simulations/{v['id']}/start")
    goto(clock, 1800)
    assert states(view(api, v["id"])) == {101: "delivered"}
    goto(clock, 3120)  # 09:52 — дрон свободен
    v = view(api, v["id"])
    assert v["status"] == "completed" and plan_status(api, plan["id"]) == "completed"
    assert all_states(api) == {101: "delivered", 102: "open", 103: "open", 104: "open"}


def test_three_cycles_forward_delivered_after_last_part(api: TestClient, reference: Any, clock: FakeClock) -> None:
    patch(api, 102, ready_at=iso(9, 0))
    resp = api.post("/api/requests", json=new_request(
        destination_id="pad-north", cargo={"name": "Комплект датчиков", "kind": "part", "units": 3, "weight_kg": 12,
                                           "divisible": True},
        ready_at=iso(9, 0), deadline_at=iso(12, 0), priority="emergency", reason="Замена датчиков",
    ))
    assert resp.status_code == 201, resp.text
    fid = resp.json()["id"]
    plan = control_plan(api, reference, forward=(fid, 1), ret={"kind": "request", "id": 102, "version": 2})
    cycles = chosen_cycles(plan)
    assert [(c["forward_units"], c["return_units"]) for c in cycles] == [(1, 1), (1, 0), (1, 0)]
    v = create_sim(api, plan["id"])
    assert v["cycles_count"] == 3
    sim_id = v["id"]
    api.post(f"/api/simulations/{sim_id}/start")

    unload = [p for c in cycles for p in c["phases"] if p["kind"] == "unload"]
    first_out = phase(cycles, "outbound")["start_s"]
    loaded = phase(cycles, "load")["end_s"]
    handed = phase(cycles, "handover")["end_s"]

    goto(clock, first_out)
    assert states(view(api, sim_id)) == {fid: "in_transit", 102: "assigned"}
    goto(clock, unload[0]["end_s"])  # первая часть передана — заявка ещё в пути
    assert states(view(api, sim_id)) == {fid: "in_transit", 102: "assigned"}
    goto(clock, loaded)
    assert states(view(api, sim_id)) == {fid: "in_transit", 102: "in_transit"}
    goto(clock, handed)  # проба передана в первом цикле
    assert states(view(api, sim_id)) == {fid: "in_transit", 102: "delivered"}
    goto(clock, unload[1]["end_s"])
    assert states(view(api, sim_id)) == {fid: "in_transit", 102: "delivered"}
    goto(clock, unload[2]["end_s"] - 1)
    assert states(view(api, sim_id)) == {fid: "in_transit", 102: "delivered"}
    goto(clock, unload[2]["end_s"])  # последняя часть
    assert states(view(api, sim_id)) == {fid: "delivered", 102: "delivered"}
    assert plan_status(api, plan["id"]) == "in_progress"
    goto(clock, cycles[-1]["phases"][-1]["end_s"])
    assert plan_status(api, plan["id"]) == "completed"
    assert req(api, fid)["version"] == 4  # одна смена «В пути», одна «Доставлена», без повторов по циклам


@pytest.mark.parametrize("mode", ["car", "helicopter"])
def test_other_transport(api: TestClient, reference: Any, clock: FakeClock, mode: str) -> None:
    p = preview(api, selection(reference, mode=mode))
    if not p["confirm"]["allowed"]:
        pytest.skip(f"{mode}: план не подтверждается в контрольных условиях")
    plan = confirm(api, confirm_body(p, accept_lateness=p["confirm"]["requires_lateness_acceptance"]))
    v = create_sim(api, plan["id"])
    assert v["mode"] == mode and v["vehicle_id"] == plan["vehicle_id"]
    resolved = plan["preview"]["variants"]["with_return"]["result"]["resolved"]
    expected = resolved["road_route"]["geometry"] if mode == "car" else resolved["air_route"]["geometry"]
    assert v["route_geometry"] == expected
    api.post(f"/api/simulations/{v['id']}/start")
    goto(clock, chosen_cycles(plan)[-1]["phases"][-1]["end_s"])
    assert states(view(api, v["id"])) == {101: "delivered", 102: "delivered"}
    assert plan_status(api, plan["id"]) == "completed"


# ---------------------------------------------------------------------------
# Отмена плана с созданной симуляцией
# ---------------------------------------------------------------------------


def test_cancel_confirmed_plan_deletes_created_simulation(api: TestClient, reference: Any, plan_settings: Settings) -> None:
    plan = control_plan(api, reference)
    sim_id = create_sim(api, plan["id"])["id"]
    resp = api.post(f"/api/plans/{plan['id']}/cancel")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "cancelled" and body["simulation"] is None
    assert_error(api.get(f"/api/simulations/{sim_id}"), 404, "not_found")
    with connection(plan_settings.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM sim_events WHERE simulation_id = ?", (sim_id,)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM simulations WHERE plan_id IS NOT NULL").fetchone()[0] == 0
    assert (req(api, 101)["state"], req(api, 102)["state"]) == ("open", "open")
