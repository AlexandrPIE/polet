"""Симуляция рейса (ARCHITECTURE §10, §15.7): ``advance`` с подставным временем, сервис и API на временной БД.

Расписания берутся из настоящего ядра (``engine.calculate``) по фабрике ``make_resolved``; настенное время —
подставное: в домене — параметр ``now``, в API — подмена ``services.simulations.utc_now``.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.data.reference import point_by_id
from app.domain import engine, geo
from app.domain import simulation as sim
from app.domain.models import LineString, Reference, SimEvent, SimulationView
from app.main import create_app
from app.services import simulations as service
from app.storage.simulations_repo import SimulationRecord
from tests.conftest import SCENARIO_CLOCK
from tests.engine_factories import leg, make_resolved, plan_resolved, request_102, road_route
from tests.test_contract import assert_error
from tests.test_models import demo_inputs

T0 = datetime(2026, 12, 5, 0, 0, tzinfo=UTC)


def at(seconds: float) -> datetime:
    return T0 + timedelta(seconds=seconds)


def demo_source(reference: Reference) -> sim.ScheduleSource:
    """Демо-расчёт §5.5: один цикл, ожидание пробы, обратный груз."""
    return sim.source_from_result(engine.calculate(make_resolved(reference)), "drone", reference.comm_zones)


def three_cycle_source(reference: Reference) -> sim.ScheduleSource:
    """Делимый груз 12 кг при пределе 5 кг и одна готовая проба — три цикла по 4 кг, проба в первом (§15.8)."""
    resolved = plan_resolved(
        reference,
        forward=leg(name="Расходные материалы", units=3, weight_kg=12, divisible=True, ready_s=0, deadline_s=7200,
                    request_id=101),
        return_cargo=request_102(ready_s=0, deadline_s=None),
        infrastructure={"charging_base": "yes"},
    )
    result = engine.calculate(resolved)
    assert result.vehicles.drone.status == "pass", result.vehicles.drone.findings
    return sim.source_from_result(result, "drone", reference.comm_zones)


def run_all(state: sim.SimState, until_s: float) -> tuple[sim.SimState, list[sim.NewEvent]]:
    """Продвигать по секунде настенного времени (×speedup) до ``until_s`` настенных секунд от T0."""
    events: list[sim.NewEvent] = []
    t = 0.0
    while t <= until_s:
        state, ev = sim.advance(state, at(t))
        events += ev
        t += 1.0
    return state, events


# ---------------------------------------------------------------------------
# Порядок событий
# ---------------------------------------------------------------------------


def test_single_cycle_event_order(reference: Reference) -> None:
    source = demo_source(reference)
    assert len(source.cycles) == 1
    state = sim.new_state(source, 60)
    state, events = sim.start(state, at(0))
    state, more = sim.advance(state, at(10_000))
    events += more
    assert state.status == "completed"
    assert [e.type for e in events] == [
        "simulation_started",
        "cycle_started",  # prep
        "phase_started",  # outbound
        "comm_zone_entered", "comm_zone_exited",
        "phase_started",  # unload
        "forward_delivered",
        "phase_started",  # wait_return
        "phase_started",  # load
        "return_loaded",
        "phase_started",  # inbound
        "comm_zone_entered", "comm_zone_exited",
        "phase_started",  # handover
        "return_handed_over",
        "phase_started",  # service
        "flight_completed",
    ]
    phases = [(e.payload["phase"], e.payload["boundary"]) for e in events if "phase" in e.payload]
    assert phases[:3] == [("prep", "start"), ("outbound", "start"), ("outbound", None)]
    assert ("unload", "end") in phases and ("load", "end") in phases and ("handover", "end") in phases
    assert [e.seq for e in events] == list(range(1, len(events) + 1))
    times = [e.model_time_s for e in events]
    assert times == sorted(times)
    assert all(e.visible for e in events)
    # Номер последнего события и конец модели — в состоянии.
    assert state.last_seq == len(events)
    assert state.model_time_s == pytest.approx(source.model_end_s)


def test_payload_flags_for_request_transitions(reference: Reference) -> None:
    """Флаги payload позволяют применить таблицу §15.7 без разбора расписания."""
    source = three_cycle_source(reference)
    assert [(c.forward_units, c.return_units) for c in source.cycles] == [(1, 1), (1, 0), (1, 0)]
    items = sim.timeline(source)
    cycle_starts = [i.payload["cycle_index"] for i in items if i.type == "cycle_started"]
    assert cycle_starts == [1, 2, 3]

    first_out = [i for i in items if i.type == "phase_started" and i.payload["first_forward_outbound"]]
    assert len(first_out) == 1 and first_out[0].payload["cycle_index"] == 1 and first_out[0].payload["phase"] == "outbound"

    delivered = [i for i in items if i.type == "forward_delivered"]
    assert [i.payload["cycle_index"] for i in delivered] == [1, 2, 3]
    assert [i.payload["last_forward_cycle"] for i in delivered] == [False, False, True]
    assert all(i.payload["phase"] == "unload" and i.payload["boundary"] == "end" for i in delivered)
    assert "Прямой груз доставлен полностью" in delivered[-1].message

    loaded = [i for i in items if i.type == "return_loaded"]
    assert len(loaded) == 1 and loaded[0].payload["first_return_load"] is True
    handed = [i for i in items if i.type == "return_handed_over"]
    assert len(handed) == 1 and handed[0].payload["last_return_handover"] is True

    done = [i for i in items if i.type == "flight_completed"]
    assert len(done) == 1 and done[0].payload["last_cycle"] is True and done[0].model_time_s == source.model_end_s
    for i in items:
        assert i.payload["cycles_count"] == 3
        assert "at" not in i.payload  # у симуляции расчёта нет start_at


def test_start_at_puts_moment_into_payload(reference: Reference) -> None:
    start_at = SCENARIO_CLOCK
    source = demo_source(reference).model_copy(update={"start_at": start_at})
    first = sim.timeline(source)[1]
    assert datetime.fromisoformat(first.payload["at"]) == start_at + timedelta(seconds=first.model_time_s)


def test_events_wall_time_follows_speedup(reference: Reference) -> None:
    state = sim.new_state(demo_source(reference), 60)
    state, _ = sim.start(state, at(0))
    state, events = sim.advance(state, at(30))
    outbound = next(e for e in events if e.payload.get("phase") == "outbound")
    # Вылет в модельные 720 с при ×60 — через 12 настенных секунд после запуска.
    assert outbound.wall_time == at(12)


# ---------------------------------------------------------------------------
# Пауза, завершение, повторный запуск
# ---------------------------------------------------------------------------


def test_pause_stops_model_time(reference: Reference) -> None:
    state = sim.new_state(demo_source(reference), 60)
    state, _ = sim.start(state, at(0))
    state, _ = sim.advance(state, at(10))
    assert state.model_time_s == pytest.approx(600)
    state, events = sim.pause(state, at(15))
    assert state.status == "paused" and state.model_time_s == pytest.approx(900)
    assert events[-1].type == "simulation_paused"
    state, events = sim.advance(state, at(500))
    assert events == [] and state.model_time_s == pytest.approx(900)
    assert sim.telemetry(state, at(500)).model_time_s == pytest.approx(900)
    with pytest.raises(sim.SimulationConflict):
        sim.pause(state, at(501))
    state, events = sim.resume(state, at(1000), speedup=120)
    assert events[0].type == "simulation_resumed" and state.speedup == 120
    state, _ = sim.advance(state, at(1001))
    assert state.model_time_s == pytest.approx(1020)


def test_completion(reference: Reference) -> None:
    source = demo_source(reference)
    state = sim.new_state(source, 300)
    state, _ = sim.start(state, at(0))
    state, events = sim.advance(state, at(source.model_end_s / 300 + 1))
    assert state.status == "completed" and events[-1].type == "flight_completed"
    tel = sim.telemetry(state, at(100))
    assert tel.flight_status == "completed"
    assert tel.forward_cargo == "delivered" and tel.forward_delivered_units == 1
    assert tel.return_cargo == "handed_over" and tel.return_handed_over_kg == pytest.approx(3)
    assert tel.position == (source.line.coordinates[0][0], source.line.coordinates[0][1])
    assert sim.advance(state, at(10_000)) == (state, [])
    with pytest.raises(sim.SimulationConflict):
        sim.resume(state, at(101))


def test_restart_replays_from_zero(reference: Reference) -> None:
    source = demo_source(reference)
    state = sim.new_state(source, 300)
    state, first = sim.start(state, at(0))
    state, more = sim.advance(state, at(100))
    first += more
    assert state.status == "completed"
    with pytest.raises(sim.SimulationConflict):
        sim.start(state, at(101))
    state, events = sim.restart(state, at(200), speedup=60)
    assert events[0].type == "simulation_restarted" and events[0].payload["run"] == 2
    assert events[1].type == "cycle_started"
    assert state.status == "running" and state.model_time_s == 0 and state.speedup == 60
    assert events[0].seq == first[-1].seq + 1  # журнал продолжается
    state, more = sim.advance(state, at(200 + source.model_end_s / 60 + 1))
    replayed = [e.type for e in events[1:] + more]
    assert replayed == [e.type for e in first[1:]]


def test_flight_and_cargo_statuses_by_phase(reference: Reference) -> None:
    source = demo_source(reference)
    expected = {
        "prep": "preparing", "outbound": "to_site", "unload": "arrived", "wait_return": "waiting_return",
        "load": "arrived", "inbound": "returning", "handover": "returning", "service": "completed",
    }
    for phase in source.cycles[0].phases:
        snap = sim.snapshot_at(source, (phase.start_s + phase.end_s) / 2)
        assert snap.phase == phase.kind and snap.flight_status == expected[phase.kind], phase.kind
    mid = lambda kind: next((p.start_s + p.end_s) / 2 for p in source.cycles[0].phases if p.kind == kind)  # noqa: E731
    assert sim.snapshot_at(source, mid("prep")).forward_cargo == "waiting"
    assert sim.snapshot_at(source, mid("prep")).return_cargo == "awaiting_ready"
    assert sim.snapshot_at(source, mid("outbound")).forward_cargo == "in_transit"
    assert sim.snapshot_at(source, mid("wait_return")).forward_cargo == "delivered"
    assert sim.snapshot_at(source, mid("load")).return_cargo == "awaiting_loading"
    assert sim.snapshot_at(source, mid("inbound")).return_cargo == "returning"
    assert sim.snapshot_at(source, mid("service")).return_cargo == "handed_over"
    # До запуска — «Запланирован».
    tel = sim.telemetry(sim.new_state(source, 60), at(0))
    assert tel.flight_status == "planned" and tel.phase is None and tel.cycle_index is None


def test_wait_forward_maps_to_preparing(reference: Reference) -> None:
    resolved = make_resolved(reference, forward=leg(units=1, weight_kg=2, ready_s=3600, deadline_s=10_800),
                             return_cargo=None)
    source = sim.source_from_result(engine.calculate(resolved), "drone", reference.comm_zones)
    wait = next(p for p in source.cycles[0].phases if p.kind == "wait_forward")
    snap = sim.snapshot_at(source, (wait.start_s + wait.end_s) / 2)
    assert snap.flight_status == "preparing" and snap.forward_cargo == "waiting" and snap.return_cargo == "none"
    item = next(i for i in sim.timeline(source) if i.payload["phase"] == "wait_forward")
    assert item.type == "phase_started" and "ожидание готовности прямого груза" in item.message


def test_multi_cycle_between_cycles_is_preparing(reference: Reference) -> None:
    source = three_cycle_source(reference)
    service_1 = next(p for p in source.cycles[0].phases if p.kind == "service")
    snap = sim.snapshot_at(source, (service_1.start_s + service_1.end_s) / 2)
    assert snap.flight_status == "preparing" and snap.cycle_index == 1
    assert snap.forward_cargo == "in_transit" and snap.forward_delivered_units == 1
    snap = sim.snapshot_at(source, source.cycles[1].start_s + 1)
    assert snap.cycle_index == 2 and snap.phase == "prep"


# ---------------------------------------------------------------------------
# Потеря и восстановление связи
# ---------------------------------------------------------------------------


def test_link_loss_freezes_telemetry_and_hides_events(reference: Reference) -> None:
    source = demo_source(reference)
    state = sim.new_state(source, 60)
    state, _ = sim.start(state, at(0))
    state, _ = sim.advance(state, at(13))  # модельные 780 с — в полёте туда
    state, events = sim.set_link(state, at(13), "lost")
    assert [e.type for e in events] == ["link_lost"] and events[0].visible
    frozen = sim.telemetry(state, at(13))
    assert frozen.stale and frozen.flight_status == "to_site"

    state, hidden = sim.advance(state, at(40))  # модельные 2400 с: прибытие, доставка, ожидание
    assert hidden and not any(e.visible for e in hidden)
    assert state.hidden_seqs == [e.seq for e in hidden]
    tel = sim.telemetry(state, at(40))
    assert tel.stale and tel.position == frozen.position and tel.model_time_s == frozen.model_time_s
    assert tel.age_s == pytest.approx(27) and tel.received_at == at(13)
    planned = sim.planned_position(state)
    assert planned is not None and planned.model_time_s == pytest.approx(2400)
    assert planned.flight_status != frozen.flight_status and planned.position != frozen.position
    assert sim.telemetry(state, at(45)).age_s == pytest.approx(32)  # возраст сигнала растёт

    # Повторная «потеря» ничего не меняет.
    same, none = sim.set_link(state, at(40), "lost")
    assert none == [] and same.link_changed_at == at(13)

    state, events = sim.set_link(state, at(41), "online")
    restored = events[-1]
    assert restored.type == "link_restored" and restored.visible
    hidden_total = [e.seq for e in hidden] + [e.seq for e in events[:-1]]
    assert restored.payload["revealed_seqs"] == hidden_total == sorted(hidden_total)
    assert restored.payload["late_count"] == len(hidden_total)
    assert restored.message == f"Связь восстановлена, {sim.late_events_text(len(hidden_total))}"
    tel = sim.telemetry(state, at(41))
    assert not tel.stale and tel.model_time_s == pytest.approx(2460) and tel.age_s == 0
    assert sim.planned_position(state) is None and state.hidden_seqs == []


def test_control_events_visible_while_lost(reference: Reference) -> None:
    state = sim.new_state(demo_source(reference), 60)
    state, _ = sim.set_link(state, at(0), "lost")
    state, events = sim.start(state, at(0))
    assert events[0].type == "simulation_started" and events[0].visible
    assert events[1].type == "cycle_started" and not events[1].visible
    state, events = sim.pause(state, at(5))
    assert events[-1].type == "simulation_paused" and events[-1].visible


def test_restart_while_lost_discards_hidden(reference: Reference) -> None:
    state = sim.new_state(demo_source(reference), 60)
    state, _ = sim.start(state, at(0))
    state, _ = sim.set_link(state, at(1), "lost")
    state, hidden = sim.advance(state, at(30))
    assert hidden
    state, events = sim.restart(state, at(31))
    restart_ev = events[0]
    assert restart_ev.type == "simulation_restarted"
    assert restart_ev.payload["discarded_hidden_count"] == len(hidden) and restart_ev.payload["link_reset"] is True
    assert state.link == "online" and state.hidden_seqs == [] and all(e.visible for e in events)


@pytest.mark.parametrize(("n", "text"), [(1, "получено 1 отложенное событие"), (3, "получено 3 отложенных события"),
                                         (5, "получено 5 отложенных событий"), (11, "получено 11 отложенных событий"),
                                         (0, "получено 0 отложенных событий")])
def test_late_events_text(n: int, text: str) -> None:
    assert sim.late_events_text(n) == text


# ---------------------------------------------------------------------------
# Остановка при перезапуске сервера (домен)
# ---------------------------------------------------------------------------


def test_stop_for_server_restart(reference: Reference) -> None:
    state = sim.new_state(demo_source(reference), 60)
    assert sim.stop_for_server_restart(state, at(0)) == (state, [])  # созданная остаётся созданной
    state, _ = sim.start(state, at(0))
    state, _ = sim.advance(state, at(10))
    stopped, events = sim.stop_for_server_restart(state, at(500))
    assert stopped.status == "stopped" and stopped.model_time_s == pytest.approx(600)
    assert [(e.type, e.message) for e in events] == [("simulation_stopped", "Сервер перезапущен, симуляция остановлена")]
    assert sim.advance(stopped, at(600)) == (stopped, [])
    assert sim.telemetry(stopped, at(600)).flight_status == "stopped"
    with pytest.raises(sim.SimulationConflict, match="Повторный запуск"):
        sim.resume(stopped, at(601))
    again, events = sim.restart(stopped, at(700))
    assert again.status == "running" and events[0].type == "simulation_restarted"


# ---------------------------------------------------------------------------
# Автомобиль: движение по дорожной линии
# ---------------------------------------------------------------------------


def test_advance_along_road_line_for_car(reference: Reference) -> None:
    base = point_by_id(reference, "base")
    north = point_by_id(reference, "pad-north")
    assert base is not None and north is not None
    # Дорога с изломом: сначала на восток, потом на север — заметно в стороне от воздушной прямой.
    bend = (111.90, 60.36)
    coords = [(base.lon, base.lat), bend, (north.lon, north.lat)]
    road_m = geo.polyline_length_m(coords)
    road = road_route("base", "pad-north", distance_m=road_m).model_copy(
        update={"geometry": LineString(type="LineString", coordinates=coords)}
    )
    result = engine.calculate(make_resolved(reference, road=road))
    assert result.vehicles.car.status == "pass"
    source = sim.source_from_result(result, "car", reference.comm_zones)
    assert source.mode == "car" and source.vehicle_id == "pickup-4x4"
    assert source.line.coordinates == coords and source.air_route.geometry.coordinates != coords

    outbound = next(p for p in source.cycles[0].phases if p.kind == "outbound")
    state = sim.new_state(source, 60)
    state, _ = sim.start(state, at(0))
    # Модельное время — доля плеча, на которой машина у излома.
    f_bend = geo.haversine_m(coords[0], coords[1]) / road_m
    t_bend = outbound.start_s + f_bend * (outbound.end_s - outbound.start_s)
    state, events = sim.advance(state, at(t_bend / 60))
    tel = sim.telemetry(state, at(t_bend / 60))
    assert tel.flight_status == "to_site" and tel.route_fraction == pytest.approx(f_bend, abs=1e-6)
    assert tel.position[0] == pytest.approx(bend[0], abs=1e-6) and tel.position[1] == pytest.approx(bend[1], abs=1e-6)
    assert any("выезд" in e.message for e in events)

    inbound = next(p for p in source.cycles[0].phases if p.kind == "inbound")
    state, _ = sim.advance(state, at(inbound.start_s / 60 + (inbound.end_s - inbound.start_s) / 4 / 60))
    tel = sim.telemetry(state, at(0))
    assert tel.flight_status == "returning" and tel.route_fraction == pytest.approx(0.75, abs=1e-6)
    state, _ = sim.advance(state, at(10_000))
    assert state.status == "completed"


def test_source_from_result_rejects_failing_vehicle(reference: Reference) -> None:
    result = engine.calculate(make_resolved(reference, weather="adverse"))
    assert result.vehicles.drone.status == "fail"
    with pytest.raises(sim.SourceUnavailable, match="Дрон не проходит проверку модели"):
        sim.source_from_result(result, "drone", reference.comm_zones)
    no_road = engine.calculate(make_resolved(reference, road=road_route("base", "pad-north", status="not_found")))
    with pytest.raises(sim.SourceUnavailable):
        sim.source_from_result(no_road, "car", reference.comm_zones)


# ---------------------------------------------------------------------------
# Сервис и API на временной БД
# ---------------------------------------------------------------------------


class FakeClock:
    def __init__(self) -> None:
        self.now = T0

    def __call__(self) -> datetime:
        return self.now

    def tick(self, seconds: float) -> None:
        self.now += timedelta(seconds=seconds)


@pytest.fixture
def sim_settings(tmp_path: Path) -> Settings:
    return Settings(db_path=tmp_path / "sim.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    c = FakeClock()
    monkeypatch.setattr(service, "utc_now", c)
    return c


@pytest.fixture
def api(sim_settings: Settings, clock: FakeClock) -> Iterator[TestClient]:
    with TestClient(create_app(sim_settings)) as c:
        yield c


def demo_order(client: TestClient) -> tuple[str, str]:
    order = next(o for o in client.get("/api/orders").json() if o["is_demo"])
    detail = client.get(f"/api/orders/{order['id']}").json()
    return order["id"], detail["scenarios"][0]["id"]


def create_demo_simulation(client: TestClient, speedup: int = 60) -> dict[str, Any]:
    order_id, scenario_id = demo_order(client)
    resp = client.post(f"/api/orders/{order_id}/simulation", json={"scenario_id": scenario_id, "speedup": speedup})
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_api_create_and_view(api: TestClient, clock: FakeClock) -> None:
    view = create_demo_simulation(api)
    SimulationView.model_validate(view)
    order_id, scenario_id = demo_order(api)
    assert (view["order_id"], view["scenario_id"], view["plan_id"]) == (order_id, scenario_id, None)
    assert view["status"] == "created" and view["mode"] == "drone" and view["vehicle_id"] == "drone-30"
    assert view["start_at"] is None and view["requests"] == [] and view["events"] == []
    assert view["route_geometry"] == view["air_route"]["geometry"]
    assert view["telemetry"]["flight_status"] == "planned" and view["planned"] is None
    assert view["clock"]["model_time_s"] == 0 and view["clock"]["speedup"] == 60
    assert view["cycles_count"] == 1
    # Последняя симуляция видна в списке расчётов.
    order = next(o for o in api.get("/api/orders").json() if o["is_demo"])
    assert order["last_simulation"]["id"] == view["id"] and order["last_simulation"]["status"] == "created"


def test_api_errors(api: TestClient, reference: Reference) -> None:
    order_id, scenario_id = demo_order(api)
    assert_error(api.post("/api/orders/nope/simulation", json={"scenario_id": scenario_id}), 404, "not_found")
    assert_error(api.post(f"/api/orders/{order_id}/simulation", json={"scenario_id": "nope"}), 404, "not_found")
    assert_error(api.get("/api/simulations/nope"), 404, "not_found")
    assert_error(api.post("/api/simulations/nope/start"), 404, "not_found")
    view = create_demo_simulation(api)
    assert_error(api.post(f"/api/simulations/{view['id']}/pause"), 409, "conflict")
    assert_error(api.post(f"/api/simulations/{view['id']}/resume"), 409, "conflict")
    assert api.post(f"/api/simulations/{view['id']}/start").status_code == 200
    err = assert_error(api.post(f"/api/simulations/{view['id']}/start"), 409, "conflict")
    assert "Повторный запуск" in err["message"]


@pytest.mark.parametrize(
    ("patch", "text"),
    [
        ({"destination_id": "pad-west", "infrastructure": {"pad_destination": "unknown"}}, "недостаточно данных"),
        ({"weather": "adverse"}, "не проходит проверку модели"),
    ],
)
def test_api_409_when_drone_does_not_pass(api: TestClient, reference: Reference, patch: dict[str, Any], text: str) -> None:
    draft = demo_inputs(reference)
    if "weather" in patch:
        draft["weather"] = next(w for w in reference.weather_presets if w.id == patch["weather"]).weather.model_dump(mode="json")
    else:
        draft["destination_id"] = patch["destination_id"]
        draft["infrastructure"] |= patch["infrastructure"]
    created = api.post("/api/orders", json={"draft": draft, "calculate": True})
    assert created.status_code == 201, created.text
    detail = created.json()
    assert detail["scenarios"][0]["result"]["vehicles"]["drone"]["status"] != "pass"
    err = assert_error(
        api.post(f"/api/orders/{detail['id']}/simulation", json={"scenario_id": detail["scenarios"][0]["id"]}),
        409, "conflict",
    )
    assert text in err["message"] and "симуляция недоступна" in err["message"]


def test_api_409_for_uncalculated_or_stale_scenario(api: TestClient, reference: Reference) -> None:
    draft = demo_inputs(reference)
    created = api.post("/api/orders", json={"draft": draft, "calculate": False}).json()
    err = assert_error(
        api.post(f"/api/orders/{created['id']}/simulation", json={"scenario_id": created["scenarios"][0]["id"]}),
        409, "conflict",
    )
    assert "не рассчитан" in err["message"]
    calc = api.post("/api/orders", json={"draft": draft, "calculate": True}).json()
    changed = draft | {"deadline_h": 3}
    assert api.put(f"/api/orders/{calc['id']}", json={"draft": changed}).status_code == 200
    err = assert_error(
        api.post(f"/api/orders/{calc['id']}/simulation", json={"scenario_id": calc["scenarios"][0]["id"]}),
        409, "conflict",
    )
    assert "пересчитайте" in err["message"]


def test_api_demo_runs_to_completion_with_link_loss(api: TestClient, clock: FakeClock) -> None:
    sim_id = create_demo_simulation(api, speedup=300)["id"]
    view = api.post(f"/api/simulations/{sim_id}/start").json()
    assert view["status"] == "running" and [e["type"] for e in view["events"]] == ["simulation_started", "cycle_started"]

    clock.tick(3)  # модельные 900 с — полёт туда
    view = api.get(f"/api/simulations/{sim_id}").json()
    assert view["telemetry"]["flight_status"] == "to_site" and view["clock"]["model_time_s"] == pytest.approx(900)

    lost = api.post(f"/api/simulations/{sim_id}/connection", json={"state": "lost"}).json()
    assert lost["link"]["state"] == "lost" and lost["link"]["lost_at_model_s"] == pytest.approx(900)
    assert lost["events"][-1]["type"] == "link_lost"
    seen = len(lost["events"])

    clock.tick(5)  # модельные 2400 с
    view = api.get(f"/api/simulations/{sim_id}").json()
    assert view["telemetry"]["stale"] and view["telemetry"]["model_time_s"] == pytest.approx(900)
    assert view["telemetry"]["age_s"] == pytest.approx(5)
    assert view["planned"]["model_time_s"] == pytest.approx(2400) and view["planned"]["flight_status"] == "arrived"
    assert view["clock"]["model_time_s"] == pytest.approx(2400)
    assert len(view["events"]) == seen  # события рейса скрыты

    view = api.post(f"/api/simulations/{sim_id}/connection", json={"state": "online"}).json()
    late = [e for e in view["events"] if e["late"]]
    assert late and [e["seq"] for e in late] == sorted(e["seq"] for e in late)
    assert view["events"][-1]["type"] == "link_restored"
    assert view["events"][-1]["payload"]["late_count"] == len(late)
    assert view["events"][-1]["message"].startswith("Связь восстановлена, получено")
    assert not view["telemetry"]["stale"] and view["planned"] is None
    assert [e["seq"] for e in view["events"]] == sorted(e["seq"] for e in view["events"])

    clock.tick(60)
    view = api.get(f"/api/simulations/{sim_id}").json()
    assert view["status"] == "completed" and view["telemetry"]["flight_status"] == "completed"
    assert view["events"][-1]["type"] == "flight_completed"
    assert view["clock"]["model_time_s"] == view["clock"]["model_end_s"]
    SimulationView.model_validate(view)

    view = api.post(f"/api/simulations/{sim_id}/restart", json={"speedup": 120}).json()
    assert view["status"] == "running" and view["clock"]["speedup"] == 120 and view["clock"]["model_time_s"] == 0
    assert view["events"][-2]["type"] == "simulation_restarted"


def test_api_pause_and_resume(api: TestClient, clock: FakeClock) -> None:
    sim_id = create_demo_simulation(api)["id"]
    api.post(f"/api/simulations/{sim_id}/start")
    clock.tick(10)
    view = api.post(f"/api/simulations/{sim_id}/pause").json()
    assert view["status"] == "paused" and view["clock"]["model_time_s"] == pytest.approx(600)
    clock.tick(100)
    assert api.get(f"/api/simulations/{sim_id}").json()["clock"]["model_time_s"] == pytest.approx(600)
    view = api.post(f"/api/simulations/{sim_id}/resume", json={"speedup": 30}).json()
    assert view["status"] == "running" and view["clock"]["speedup"] == 30
    clock.tick(2)
    assert api.get(f"/api/simulations/{sim_id}").json()["clock"]["model_time_s"] == pytest.approx(660)


def test_server_restart_stops_simulation(sim_settings: Settings, clock: FakeClock) -> None:
    with TestClient(create_app(sim_settings)) as c:
        sim_id = create_demo_simulation(c)["id"]
        created_id = create_demo_simulation(c)["id"]
        c.post(f"/api/simulations/{sim_id}/start")
        clock.tick(10)
        before = c.get(f"/api/simulations/{sim_id}").json()
    clock.tick(1000)
    with TestClient(create_app(sim_settings)) as c:
        view = c.get(f"/api/simulations/{sim_id}").json()
        assert view["status"] == "stopped" and view["telemetry"]["flight_status"] == "stopped"
        assert view["clock"]["model_time_s"] == pytest.approx(before["clock"]["model_time_s"])
        assert view["events"][: len(before["events"])] == before["events"]  # журнал сохранён
        assert view["events"][-1]["type"] == "simulation_stopped"
        assert view["events"][-1]["message"] == "Сервер перезапущен, симуляция остановлена"
        assert c.get(f"/api/simulations/{created_id}").json()["status"] == "created"
        assert_error(c.post(f"/api/simulations/{sim_id}/resume"), 409, "conflict")
        view = c.post(f"/api/simulations/{sim_id}/restart").json()
        assert view["status"] == "running"
    # Повторный старт не добавляет второе событие остановки уже остановленной симуляции.
    with TestClient(create_app(sim_settings)) as c:
        view = c.get(f"/api/simulations/{sim_id}").json()
        assert [e["type"] for e in view["events"]].count("simulation_stopped") == 2


# ---------------------------------------------------------------------------
# Обработчик видимых событий (точка расширения для симуляции плана, §15.7)
# ---------------------------------------------------------------------------


def test_visible_event_handler_called_once_in_order(sim_settings: Settings, api: TestClient, clock: FakeClock,
                                                    reference: Reference) -> None:
    calls: list[tuple[int, str, bool]] = []

    def handler(conn: Any, record: SimulationRecord, event: SimEvent) -> None:
        assert conn.in_transaction
        calls.append((event.seq, event.type, event.late))

    def run(op: Any, now_s: float) -> SimulationRecord:
        with service.transaction(sim_settings) as conn:
            record = service.require_simulation(conn, sim_id)
            before = service.state_of(record)
            state, events = sim.advance(before, at(now_s))
            if op is not None:
                state, more = op(state, at(now_s))
                events += more
            return service._commit_step(conn, record, before, state, events, at(now_s), handler)

    sim_id = create_demo_simulation(api)["id"]
    run(lambda s, t: sim.start(s, t), 0)
    assert calls == [(1, "simulation_started", False), (2, "cycle_started", False)]
    run(None, 0)
    run(None, 0)
    assert len(calls) == 2  # повторное продвижение без новых событий обработчик не зовёт

    run(lambda s, t: sim.set_link(s, t, "lost"), 13)
    assert calls[-1][1] == "link_lost"
    n = len(calls)
    run(None, 30)
    run(None, 40)
    assert len(calls) == n  # скрытые события обработчик не получает

    run(lambda s, t: sim.set_link(s, t, "online"), 41)
    revealed = calls[n:-1]
    assert revealed and all(late for _, _, late in revealed)
    assert [seq for seq, _, _ in revealed] == sorted(seq for seq, _, _ in revealed)
    assert calls[-1][1] == "link_restored" and calls[-1][0] > revealed[-1][0]

    run(None, 1000)
    seqs = [seq for seq, _, _ in calls]
    assert len(seqs) == len(set(seqs))  # каждое событие — ровно один раз
    with service.transaction(sim_settings) as conn:
        record = service.require_simulation(conn, sim_id)
        view = service.build_view(conn, record, at(1000))
    assert [e.seq for e in view.events] == sorted(seqs)
    assert view.status == "completed"


def test_registered_hooks_for_plan_kind(sim_settings: Settings, api: TestClient, reference: Reference,
                                        monkeypatch: pytest.MonkeyPatch, clock: FakeClock) -> None:
    """Симуляция, привязанная к плану, получает обработчик из ``register_hooks("plan", …)`` во всех операциях."""
    from app.domain.models import SimulationRequestState

    seen: list[str] = []
    monkeypatch.setattr(service, "_HOOKS", {})
    service.register_hooks("plan", service.SimulationHooks(
        on_visible=lambda conn, record, event: seen.append(event.type),
        requests_view=lambda conn, record: [SimulationRequestState(id=101, direction="forward", state="assigned")],
    ))
    with service.transaction(sim_settings) as conn:
        conn.execute(
            "INSERT INTO plans(id, status, mode, vehicle_id, start_at, chosen) VALUES "
            "(1, 'confirmed', 'drone', 'drone-5', '2026-12-05T09:00:00+09:00', 'empty')"
        )
        source = demo_source(reference).model_copy(update={"start_at": SCENARIO_CLOCK})
        record = service.create_from_source(conn, source, speedup=60, plan_id=1, now=clock.now)
        with pytest.raises(ValueError):
            service.create_from_source(conn, source, speedup=60, now=clock.now)
    view = api.post(f"/api/simulations/{record.id}/start").json()
    assert view["plan_id"] == 1 and view["order_id"] is None and view["scenario_id"] is None
    assert view["start_at"] == "2026-12-05T09:00:00+09:00"
    assert view["requests"] == [{"id": 101, "direction": "forward", "state": "assigned"}]
    assert seen == ["simulation_started", "cycle_started"]
    assert "at" in view["events"][-1]["payload"]
