"""API расчётов и сценариев (ARCHITECTURE §9, §12): сквозной сценарий через ``TestClient`` на временной БД.

Расчётное ядро пишется параллельно, поэтому ``engine.calculate`` подменён правдоподобной фикстурой
(``fake_calculate``): тесты проверяют хранение, сборку входа ядра и контракт, а не формулы.
"""

from collections.abc import Iterator
import copy
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.domain import engine
from app.domain.models import (
    BreakEven,
    CalculationResult,
    Downtime,
    Finding,
    OrderDetail,
    OrderSummary,
    Recommendation,
    ResolvedParams,
    Vehicle,
    VehicleResult,
    VehicleResults,
    VsCar,
)
from app.main import create_app
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error
from tests.test_models import demo_inputs

# ---------------------------------------------------------------------------
# Подмена ядра
# ---------------------------------------------------------------------------

_NULL_RESULT: dict[str, Any] = {
    "route_distance_m": None, "effective_speed_kmh": None, "usable_range_m": None, "cycles_count": None,
    "cycles": None, "first_forward_delivery_s": None, "last_forward_delivery_s": None, "return_pickup_s": None,
    "return_wait_s": None, "return_delivered_s": None, "returned_to_base_s": None, "completed_s": None,
    "cost_total_rub": None, "cost_per_unit_rub": None, "load_factor_forward": None, "load_factor_return": None,
    "deadline_met": None, "forward_late_s": None, "return_deadline_met": None, "return_late_s": None,
    "downtime": None, "total_with_downtime_rub": None, "vs_car": None,
}


def _vehicle_result(mode: str, vehicle: Vehicle, distance_m: float | None, r: ResolvedParams) -> VehicleResult:
    if distance_m is None:
        return VehicleResult(
            mode=mode, vehicle_id=vehicle.id, status="insufficient_data",  # type: ignore[arg-type]
            findings=[Finding(code="road_route_unavailable", severity="insufficient", message="Маршрут по дорогам не найден", data={})],
            **_NULL_RESULT,
        )
    leg_s = distance_m / (vehicle.speed_kmh / 3.6)
    delivered = vehicle.prep_min * 60 + leg_s + vehicle.unload_min * 60
    cost = (vehicle.tariffs.fixed_rub or 0) + (vehicle.tariffs.per_km_rub or 0) * 2 * distance_m / 1000
    minutes = int(-(-delivered // 60))
    rate = r.downtime_rate_rub_per_min if r.downtime_applies else None
    loss = None if (r.downtime_applies and rate is None) else (minutes * rate if rate is not None else 0)
    return VehicleResult(
        mode=mode, vehicle_id=vehicle.id, status="pass", findings=[],  # type: ignore[arg-type]
        **{
            **_NULL_RESULT,
            "route_distance_m": distance_m, "effective_speed_kmh": vehicle.speed_kmh, "cycles_count": 1,
            "first_forward_delivery_s": delivered, "last_forward_delivery_s": delivered,
            "completed_s": delivered + leg_s, "cost_total_rub": cost,
            "downtime": Downtime(applies=r.downtime_applies, duration_min=minutes, rate_rub_per_min=rate, loss_rub=loss),
            "total_with_downtime_rub": None if loss is None else cost + loss,
            "vs_car": None if mode == "car" else VsCar(cost_diff_rub=None, time_diff_s=None, total_diff_rub=None, downtime_diff_rub=None),
        },
    )


def fake_calculate(resolved: ResolvedParams) -> CalculationResult:
    """Правдоподобный результат без формул ядра: один цикл, стоимость — выезд + пробег."""
    road = resolved.road_route.distance_m if resolved.road_route.status == "ok" else None
    air = resolved.air_route.distance_m
    return CalculationResult(
        formula_version=engine.FORMULA_VERSION,
        calculated_at=datetime.now(UTC),
        resolved=resolved,
        vehicles=VehicleResults(
            drone=_vehicle_result("drone", resolved.vehicles.drone, air, resolved),
            car=_vehicle_result("car", resolved.vehicles.car, road, resolved),
            helicopter=_vehicle_result("helicopter", resolved.vehicles.helicopter, air, resolved),
        ),
        recommendation=Recommendation(mode="drone", reason="Подменённое ядро (тест)"),
        break_even=BreakEven(rate_rub_per_min=None, note="Не считается в тесте"),
        assumptions=["Подменённое ядро (тест)"],
    )


class EngineSpy:
    def __init__(self) -> None:
        self.calls: list[ResolvedParams] = []
        self.fail = False

    def __call__(self, resolved: ResolvedParams) -> CalculationResult:
        if self.fail:
            raise NotImplementedError("ядро не готово")
        self.calls.append(resolved)
        return fake_calculate(resolved)


@pytest.fixture
def spy(monkeypatch: pytest.MonkeyPatch) -> EngineSpy:
    s = EngineSpy()
    monkeypatch.setattr(engine, "calculate", s)
    return s


@pytest.fixture
def cache_settings(tmp_path: Path) -> Settings:
    """Маршруты из снимка, без сети."""
    return Settings(db_path=tmp_path / "api.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def api(spy: EngineSpy, cache_settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(cache_settings)) as c:
        yield c


@pytest.fixture
def inputs(reference: Any) -> dict[str, Any]:
    return demo_inputs(reference)


def create(client: TestClient, draft: dict[str, Any], calculate: bool = True, **extra: Any) -> dict[str, Any]:
    resp = client.post("/api/orders", json={"draft": draft, "calculate": calculate, **extra})
    assert resp.status_code == 201, resp.text
    OrderDetail.model_validate(resp.json())
    return resp.json()


def user_orders(client: TestClient) -> list[dict[str, Any]]:
    return [o for o in client.get("/api/orders").json() if not o["is_demo"]]


# ---------------------------------------------------------------------------
# POST /calculate
# ---------------------------------------------------------------------------


def test_calculate_builds_resolved_params(api: TestClient, spy: EngineSpy, inputs: dict[str, Any]) -> None:
    spy.calls.clear()
    inputs["vehicle_overrides"]["drone"] = {"speed_kmh": 75, "tariffs": None}
    inputs["vehicle_overrides"]["car"] = {"speed_kmh": None, "tariffs": {"fixed_rub": 2000, "per_km_rub": None, "per_hour_rub": 1200}}
    resp = api.post("/api/calculate", json=inputs)
    assert resp.status_code == 200, resp.text
    result = CalculationResult.model_validate(resp.json())
    assert len(spy.calls) == 1
    r = spy.calls[0]
    assert result.resolved == r
    assert (r.origin.id, r.destination.id) == ("base", "pad-north")
    assert (r.vehicles.drone.id, r.vehicles.car.id, r.vehicles.helicopter.id) == ("drone-30", "pickup-4x4", "heli-mi8")
    # Переопределения применены, погодные коэффициенты — нет (их применяет ядро).
    assert r.vehicles.drone.speed_kmh == 75
    assert r.vehicles.car.tariffs.fixed_rub == 2000 and r.vehicles.car.tariffs.per_km_rub is None
    assert r.vehicles.helicopter.speed_kmh == 200
    # Грузы: минуты и часы → секунды; у обратного срока нет.
    assert (r.forward.ready_s, r.forward.deadline_s, r.forward.request_id) == (0, 7200, None)
    assert r.return_cargo is not None and (r.return_cargo.ready_s, r.return_cargo.deadline_s) == (2400, None)
    assert (r.downtime_applies, r.downtime_rate_rub_per_min) == (True, 10000)
    assert r.near_limit_ratio == 0.8
    # Маршруты: воздушный по гаверсинусу, дорожный из снимка.
    assert round(r.air_route.distance_m / 1000, 1) == 11.2
    assert r.road_route.status == "ok" and r.road_route.from_cache
    assert round((r.road_route.distance_m or 0) / 1000, 1) == 14.1
    # Происхождение.
    pm = r.provenance_map
    assert pm["vehicles.drone.speed_kmh"].kind == "user_input"
    assert pm["vehicles.drone.payload_kg"].kind == "synthetic"
    assert pm["vehicles.car.tariffs.fixed_rub"].kind == "user_input"
    assert pm["vehicles.car.tariffs.per_km_rub"].kind == "user_input"
    assert pm["vehicles.car.tariffs.per_hour_rub"].kind == "synthetic"
    assert pm["weather.wind_ms"].kind == "synthetic"
    assert pm["infrastructure.charging_site"].kind == "synthetic"
    assert pm["infrastructure.connectivity"].kind == "synthetic"
    assert pm["forward.weight_kg"].kind == "user_input"
    # Ставка по умолчанию — 180; ставка 10 000 из демо-расчёта отличается от неё — введена пользователем.
    assert pm["downtime_rate_rub_per_min"].kind == "user_input"


def test_calculate_marks_user_changes(api: TestClient, spy: EngineSpy, inputs: dict[str, Any]) -> None:
    inputs["weather"]["wind_ms"] = 7
    inputs["weather"]["preset"] = "custom"
    inputs["infrastructure"]["charging_site"] = "yes"
    inputs["downtime_rate_rub_per_min"] = 5000
    assert api.post("/api/calculate", json=inputs).status_code == 200
    pm = spy.calls[-1].provenance_map
    assert pm["weather.wind_ms"].kind == "user_input"
    assert pm["weather.temperature_c"].kind == "synthetic"
    assert pm["infrastructure.charging_site"].kind == "user_input"
    assert pm["downtime_rate_rub_per_min"].kind == "user_input"


def test_calculate_null_rate_and_no_return(api: TestClient, spy: EngineSpy, inputs: dict[str, Any]) -> None:
    inputs["return_cargo"] = None
    inputs["downtime_rate_rub_per_min"] = None
    body = api.post("/api/calculate", json=inputs).json()
    assert body["resolved"]["return_cargo"] is None
    assert body["resolved"]["downtime_rate_rub_per_min"] is None
    assert body["vehicles"]["drone"]["downtime"]["loss_rub"] is None
    assert spy.calls[-1].provenance_map["downtime_rate_rub_per_min"].kind == "unknown"


def test_calculate_car_without_road(api: TestClient, inputs: dict[str, Any]) -> None:
    inputs["destination_id"] = "pad-taiga"
    body = api.post("/api/calculate", json=inputs).json()
    assert body["resolved"]["road_route"]["status"] == "snap_too_far"
    assert body["resolved"]["road_route"]["distance_m"] is None


@pytest.mark.parametrize(
    ("patch", "path"),
    [
        ({"drone_id": "drone-999"}, "drone_id"),
        ({"drone_id": "pickup-4x4"}, "drone_id"),
        ({"origin_id": "mars"}, "origin_id"),
        ({"destination_id": "venus"}, "destination_id"),
        ({"destination_id": "base"}, "destination_id"),
        ({"deadline_h": -1}, "deadline_h"),
        ({"downtime_rate_rub_per_min": -5}, "downtime_rate_rub_per_min"),
    ],
)
def test_calculate_validation(api: TestClient, inputs: dict[str, Any], patch: dict[str, Any], path: str) -> None:
    err = assert_error(api.post("/api/calculate", json=inputs | patch), 422, "validation_error")
    assert err["message"] == "Проверьте введённые данные"
    assert [f["path"] for f in err["fields"]] == [path]


def test_calculate_nested_validation(api: TestClient, inputs: dict[str, Any]) -> None:
    inputs["forward"] = {"name": "", "units": 0, "weight_kg": 0, "divisible": True, "ready_after_min": -1}
    err = assert_error(api.post("/api/calculate", json=inputs), 422, "validation_error")
    assert {f["path"] for f in err["fields"]} == {
        "forward.name", "forward.units", "forward.weight_kg", "forward.ready_after_min"
    }


def test_calculate_engine_not_ready_is_501(api: TestClient, spy: EngineSpy, inputs: dict[str, Any]) -> None:
    spy.fail = True
    err = assert_error(api.post("/api/calculate", json=inputs), 501, "not_implemented")
    assert "ядро" in err["message"]


# ---------------------------------------------------------------------------
# Расчёты
# ---------------------------------------------------------------------------


def test_create_calculate_restart_read(spy: EngineSpy, cache_settings: Settings, inputs: dict[str, Any]) -> None:
    with TestClient(create_app(cache_settings)) as c:
        detail = create(c, inputs, title="Срочная доставка датчиков")
        assert detail["status"] == "calculated" and detail["is_demo"] is False
        assert detail["title"] == "Срочная доставка датчиков"
        [base] = detail["scenarios"]
        assert base["kind"] == "base" and base["name"] == "Базовый"
        assert base["result"] is not None and base["result_matches_inputs"] is True
        assert base["formula_version"] == "1.1.0" and base["calculated_at"]
        assert base["inputs"]["forward"]["weight_kg"] == 6
        first = c.get(f"/api/orders/{detail['id']}").json()
        assert first == detail
    # «Перезапуск сервера»: новое приложение на той же БД.
    with TestClient(create_app(cache_settings)) as c:
        again = c.get(f"/api/orders/{detail['id']}")
        assert again.status_code == 200
        assert again.json() == detail
        assert len(user_orders(c)) == 1


def test_create_draft_without_calculation(api: TestClient, spy: EngineSpy) -> None:
    calls = len(spy.calls)
    detail = create(api, {"origin_id": "base", "destination_id": "pad-east", "forward": {"weight_kg": 3}}, calculate=False)
    assert len(spy.calls) == calls
    assert detail["status"] == "draft"
    assert detail["title"] == "База снабжения и лаборатория (условная) → Площадка «Восточная»"
    [base] = detail["scenarios"]
    assert base["result"] is None and base["result_matches_inputs"] is False
    assert base["inputs"]["forward"]["weight_kg"] == 3 and base["inputs"]["forward"]["units"] is None
    empty = create(api, {}, calculate=False)
    assert empty["title"] == "Новый расчёт"


def test_create_validation_paths(api: TestClient, inputs: dict[str, Any]) -> None:
    partial = {"origin_id": "base", "destination_id": "pad-north", "forward": {"name": "Датчики", "weight_kg": 2}}
    err = assert_error(api.post("/api/orders", json={"draft": partial, "calculate": True}), 422, "validation_error")
    paths = {f["path"]: f["message"] for f in err["fields"]}
    assert paths["draft.forward.units"] == "Укажите количество"
    assert paths["draft.deadline_h"] == "Укажите срок"
    assert paths["draft.weather"] == "Обязательное поле"
    assert "draft.return_cargo" not in paths and "draft.downtime_rate_rub_per_min" not in paths

    err = assert_error(api.post("/api/orders", json={"draft": inputs | {"drone_id": "heli-mi8"}, "calculate": True}), 422, "validation_error")
    assert [f["path"] for f in err["fields"]] == ["draft.drone_id"]
    # Неполный черновик сохраняется, но неизвестные ссылки — нет.
    err = assert_error(api.post("/api/orders", json={"draft": {"origin_id": "mars"}}), 422, "validation_error")
    assert [f["path"] for f in err["fields"]] == ["draft.origin_id"]
    # Ошибки самой модели тела — тоже с путём через draft.
    bad = inputs | {"forward": inputs["forward"] | {"weight_kg": 0}}
    err = assert_error(api.post("/api/orders", json={"draft": bad, "calculate": True}), 422, "validation_error")
    assert err["fields"] == [{"path": "draft.forward.weight_kg", "message": "Вес должен быть больше нуля"}]
    assert user_orders(api) == []


def test_list_orders(api: TestClient, inputs: dict[str, Any]) -> None:
    draft = create(api, {"origin_id": "base"}, calculate=False)
    calculated = create(api, inputs)
    rows = api.get("/api/orders").json()
    for row in rows:
        OrderSummary.model_validate(row)
    assert [r["id"] for r in rows][:2] == [calculated["id"], draft["id"]]  # новые изменения первыми
    row = rows[0]
    assert (row["origin_id"], row["destination_id"], row["status"]) == ("base", "pad-north", "calculated")
    summary = row["last_calculation"]
    assert summary["scenario_id"] == calculated["scenarios"][0]["id"]
    assert summary["recommended_mode"] == "drone"
    assert summary["vehicles"]["drone"]["status"] == "pass"
    assert row["last_simulation"] is None
    assert rows[1]["last_calculation"] is None and rows[1]["destination_id"] is None


def test_update_title_and_draft_then_recalculate(api: TestClient, spy: EngineSpy, inputs: dict[str, Any]) -> None:
    detail = create(api, inputs)
    oid = detail["id"]
    new_draft = copy.deepcopy(inputs)
    new_draft["forward"]["weight_kg"] = 9
    resp = api.put(f"/api/orders/{oid}", json={"title": "Новое название", "draft": new_draft})
    assert resp.status_code == 200, resp.text
    upd = resp.json()
    base = upd["scenarios"][0]
    assert upd["title"] == "Новое название" and upd["status"] == "calculated"
    assert base["inputs"]["forward"]["weight_kg"] == 9
    assert base["result"]["resolved"]["forward"]["weight_kg"] == 6  # результат прежний, но устарел
    assert base["result_matches_inputs"] is False
    # Пустое название — автоматическое.
    assert api.put(f"/api/orders/{oid}", json={"title": "  "}).json()["title"].endswith("Площадка «Северная»")
    # Расчёт по сохранённому черновику.
    calc = api.post(f"/api/orders/{oid}/calculate", json={})
    assert calc.status_code == 200, calc.text
    base = calc.json()["scenarios"][0]
    assert base["result_matches_inputs"] is True
    assert base["result"]["resolved"]["forward"]["weight_kg"] == 9
    # Расчёт с новыми входами.
    other = inputs | {"destination_id": "pad-east", "infrastructure": inputs["infrastructure"] | {"charging_site": "yes", "connectivity": "full"}}
    base = api.post(f"/api/orders/{oid}/calculate", json={"inputs": other}).json()["scenarios"][0]
    assert base["inputs"]["destination_id"] == "pad-east" and base["result_matches_inputs"] is True


def test_calculate_incomplete_draft_is_422(api: TestClient) -> None:
    oid = create(api, {"origin_id": "base", "destination_id": "pad-north"}, calculate=False)["id"]
    err = assert_error(api.post(f"/api/orders/{oid}/calculate", json={}), 422, "validation_error")
    assert "draft.forward" in {f["path"] for f in err["fields"]}
    err = assert_error(api.post(f"/api/orders/{oid}/calculate", json={"inputs": {"origin_id": "base"}}), 422, "validation_error")
    assert all(f["path"].startswith("inputs.") for f in err["fields"])
    assert api.get(f"/api/orders/{oid}").json()["status"] == "draft"


def test_delete(api: TestClient, inputs: dict[str, Any]) -> None:
    oid = create(api, inputs)["id"]
    resp = api.delete(f"/api/orders/{oid}")
    assert resp.status_code == 204 and resp.content == b""
    assert_error(api.get(f"/api/orders/{oid}"), 404, "not_found")
    assert_error(api.delete(f"/api/orders/{oid}"), 404, "not_found")
    demo = next(o for o in api.get("/api/orders").json() if o["is_demo"])
    err = assert_error(api.delete(f"/api/orders/{demo['id']}"), 409, "conflict")
    assert "Демо" in err["message"]
    assert api.get(f"/api/orders/{demo['id']}").status_code == 200


def test_unknown_order_is_404_everywhere(api: TestClient, inputs: dict[str, Any]) -> None:
    for resp in (
        api.get("/api/orders/nope"),
        api.put("/api/orders/nope", json={"title": "x"}),
        api.post("/api/orders/nope/calculate", json={}),
        api.post("/api/orders/nope/scenarios"),
        api.put("/api/orders/nope/scenarios/s1", json={"inputs": inputs}),
        api.get("/api/orders/nope/scenarios/diff", params={"a": "s1", "b": "s2"}),
    ):
        assert_error(resp, 404, "not_found")


# ---------------------------------------------------------------------------
# Сценарии
# ---------------------------------------------------------------------------


def test_scenarios_flow(api: TestClient, inputs: dict[str, Any]) -> None:
    draft = create(api, inputs, calculate=False)
    err = assert_error(api.post(f"/api/orders/{draft['id']}/scenarios"), 409, "conflict")
    assert "базовый" in err["message"]

    detail = create(api, inputs)
    oid = detail["id"]
    resp = api.post(f"/api/orders/{oid}/scenarios")
    assert resp.status_code == 201, resp.text
    base, cautious = resp.json()["scenarios"]
    assert (base["kind"], cautious["kind"]) == ("base", "cautious")
    assert cautious["name"] == "Осторожный"
    assert cautious["inputs"]["weather"]["preset"] == "cautious"
    assert cautious["inputs"]["weather"]["wind_ms"] == 9
    assert cautious["inputs"]["forward"] == base["inputs"]["forward"]
    assert cautious["result"] is not None and cautious["result_matches_inputs"] is True
    assert cautious["result"]["resolved"]["scenario"]["weather"]["preset"] == "cautious"
    assert_error(api.post(f"/api/orders/{oid}/scenarios"), 409, "conflict")

    diff = api.get(f"/api/orders/{oid}/scenarios/diff", params={"a": base["id"], "b": cautious["id"]}).json()
    paths = {d["path"]: (d["a"], d["b"]) for d in diff["differences"]}
    assert diff["count"] == len(diff["differences"]) > 0
    assert paths["weather.preset"] == ("favorable", "cautious")
    assert paths["weather.factors.drone_range"] == (1.0, 0.8)
    assert not any(p.startswith("forward") for p in paths)

    # Изменение сценария → пересчёт и сохранение.
    changed = copy.deepcopy(cautious["inputs"])
    changed["forward"]["weight_kg"] = 4.5
    changed["return_cargo"]["ready_after_min"] = 55
    changed["infrastructure"]["charging_site"] = "yes"
    resp = api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": changed, "name": "Осторожный, лёгкий груз"})
    assert resp.status_code == 200, resp.text
    cautious2 = resp.json()["scenarios"][1]
    assert cautious2["name"] == "Осторожный, лёгкий груз"
    assert cautious2["result"]["resolved"]["forward"]["weight_kg"] == 4.5
    assert cautious2["result_matches_inputs"] is True
    assert resp.json()["scenarios"][0] == base  # базовый не изменился
    diff = api.get(f"/api/orders/{oid}/scenarios/diff", params={"a": base["id"], "b": cautious["id"]}).json()
    paths = {d["path"]: (d["a"], d["b"]) for d in diff["differences"]}
    assert paths["forward.weight_kg"] == (6, 4.5)
    assert paths["return_cargo.ready_after_min"] == (40, 55)
    assert paths["infrastructure.charging_site"] == ("no", "yes")

    # Ошибки входов сценария — с путём inputs.*; неизвестный сценарий — 404.
    bad = changed | {"forward": changed["forward"] | {"units": 1.5}}
    err = assert_error(api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": bad}), 422, "validation_error")
    assert err["fields"][0]["path"] == "inputs.forward.units"
    err = assert_error(api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": changed | {"drone_id": "x"}}), 422, "validation_error")
    assert err["fields"][0]["path"] == "inputs.drone_id"
    assert_error(api.put(f"/api/orders/{oid}/scenarios/nope", json={"inputs": changed}), 404, "not_found")
    assert_error(api.get(f"/api/orders/{oid}/scenarios/diff", params={"a": base["id"], "b": "nope"}), 404, "not_found")
    # Сценарий другого расчёта — тоже 404.
    assert_error(api.put(f"/api/orders/{draft['id']}/scenarios/{cautious['id']}", json={"inputs": changed}), 404, "not_found")


def test_update_base_scenario_marks_order_calculated(api: TestClient, inputs: dict[str, Any]) -> None:
    detail = create(api, {"origin_id": "base"}, calculate=False)
    base_id = detail["scenarios"][0]["id"]
    resp = api.put(f"/api/orders/{detail['id']}/scenarios/{base_id}", json={"inputs": inputs})
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "calculated"


def test_cautious_requires_fresh_base(api: TestClient, inputs: dict[str, Any]) -> None:
    oid = create(api, inputs)["id"]
    changed = copy.deepcopy(inputs)
    changed["forward"]["weight_kg"] = 7
    api.put(f"/api/orders/{oid}", json={"draft": changed})
    assert_error(api.post(f"/api/orders/{oid}/scenarios"), 409, "conflict")


def test_diff_same_scenario_is_empty(api: TestClient, inputs: dict[str, Any]) -> None:
    detail = create(api, inputs)
    sid = detail["scenarios"][0]["id"]
    diff = api.get(f"/api/orders/{detail['id']}/scenarios/diff", params={"a": sid, "b": sid}).json()
    assert {k: diff[k] for k in ("a_id", "b_id", "differences", "count")} == {
        "a_id": sid, "b_id": sid, "differences": [], "count": 0,
    }
    results = diff["results"]
    assert (results["a_status"], results["b_status"], results["status_differs"]) == ("pass", "pass", False)
    assert results["cost_total"]["delta_rub"] == 0 and results["last_forward_delivery"]["delta_s"] == 0
    # У подменённого ядра нет времени возвращения на базу: null в обоих — и разность null, а не 0.
    assert results["returned_to_base"] == {"a_s": None, "b_s": None, "delta_s": None}


def test_null_vs_object_is_one_difference(api: TestClient, inputs: dict[str, Any]) -> None:
    detail = create(api, inputs)
    oid = detail["id"]
    cautious = api.post(f"/api/orders/{oid}/scenarios").json()["scenarios"][1]
    api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": cautious["inputs"] | {"return_cargo": None}})
    diff = api.get(f"/api/orders/{oid}/scenarios/diff", params={"a": detail["scenarios"][0]["id"], "b": cautious["id"]}).json()
    rc = [d for d in diff["differences"] if d["path"].startswith("return_cargo")]
    assert rc == [{"path": "return_cargo", "a": inputs["return_cargo"], "b": None}]


# ---------------------------------------------------------------------------
# Настоящее ядро: разности итогов и происхождение грузов демо-расчёта
# ---------------------------------------------------------------------------


@pytest.fixture
def real_api(cache_settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(cache_settings)) as c:
        yield c


def _demo_with_cautious(client: TestClient) -> tuple[str, dict[str, Any], dict[str, Any]]:
    demo = next(o for o in client.get("/api/orders").json() if o["is_demo"])
    resp = client.post(f"/api/orders/{demo['id']}/scenarios")
    assert resp.status_code == 201, resp.text
    base, cautious = resp.json()["scenarios"]
    return demo["id"], base, cautious


def test_diff_results_demo_cautious(real_api: TestClient) -> None:
    oid, base, cautious = _demo_with_cautious(real_api)
    diff = real_api.get(f"/api/orders/{oid}/scenarios/diff", params={"a": base["id"], "b": cautious["id"]})
    assert diff.status_code == 200, diff.text
    results = diff.json()["results"]
    a, b = base["result"]["vehicles"]["drone"], cautious["result"]["vehicles"]["drone"]
    assert (results["a_status"], results["b_status"], results["status_differs"]) == ("pass", "pass", False)
    assert results["a_result_matches_inputs"] and results["b_result_matches_inputs"]
    assert results["cost_total"]["a_rub"] == a["cost_total_rub"] and results["cost_total"]["b_rub"] == b["cost_total_rub"]
    assert results["cost_total"]["delta_rub"] == pytest.approx(b["cost_total_rub"] - a["cost_total_rub"])
    assert results["cost_total"]["delta_rub"] > 0  # осторожная погода — дороже
    assert results["total_with_downtime"]["delta_rub"] == pytest.approx(
        b["total_with_downtime_rub"] - a["total_with_downtime_rub"]
    )
    assert results["downtime_loss"]["delta_rub"] == pytest.approx(b["downtime"]["loss_rub"] - a["downtime"]["loss_rub"])
    assert results["returned_to_base"]["delta_s"] == pytest.approx(b["returned_to_base_s"] - a["returned_to_base_s"])
    # Итог с простоем дрона против автомобиля — для фразы «на … ₽ дешевле автомобиля».
    car = base["result"]["vehicles"]["car"]
    assert a["vs_car"]["total_diff_rub"] == pytest.approx(a["total_with_downtime_rub"] - car["total_with_downtime_rub"])


def test_diff_results_use_stale_result_like_order_detail(real_api: TestClient) -> None:
    """Входы базового изменены без пересчёта: результат отдаётся, как в OrderDetail, с флагом несоответствия."""
    oid, base, cautious = _demo_with_cautious(real_api)
    changed = copy.deepcopy(base["inputs"])
    changed["forward"]["weight_kg"] = 7
    detail = real_api.put(f"/api/orders/{oid}", json={"draft": changed}).json()
    assert detail["scenarios"][0]["result_matches_inputs"] is False
    results = real_api.get(f"/api/orders/{oid}/scenarios/diff", params={"a": base["id"], "b": cautious["id"]}).json()["results"]
    assert results["a_result_matches_inputs"] is False and results["b_result_matches_inputs"] is True
    assert results["cost_total"]["a_rub"] == detail["scenarios"][0]["result"]["vehicles"]["drone"]["cost_total_rub"]


def _provenance(scenario: dict[str, Any]) -> dict[str, str]:
    return {path: p["kind"] for path, p in scenario["result"]["resolved"]["provenance_map"].items()}


def test_saving_scenario_keeps_provenance_of_unchanged_cargo(real_api: TestClient) -> None:
    oid, base, cautious = _demo_with_cautious(real_api)
    cargo_paths = ["forward.weight_kg", "forward.units", "forward.ready_s", "forward.deadline_s",
                   "return_cargo.weight_kg", "return_cargo.ready_s", "downtime_applies"]
    assert {p: _provenance(base)[p] for p in cargo_paths} == dict.fromkeys(cargo_paths, "synthetic")
    # Осторожный создан копией базового — метки грузов те же.
    assert {p: _provenance(cautious)[p] for p in cargo_paths} == dict.fromkeys(cargo_paths, "synthetic")

    # Изменили только ветер: грузы остаются synthetic, ветер — user_input.
    windy = copy.deepcopy(cautious["inputs"])
    windy["weather"]["wind_ms"] = 10
    resp = real_api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": windy})
    assert resp.status_code == 200, resp.text
    saved = _provenance(resp.json()["scenarios"][1])
    assert {p: saved[p] for p in cargo_paths} == dict.fromkeys(cargo_paths, "synthetic")
    assert saved["weather.wind_ms"] == "user_input"

    # Изменили вес прямого груза и готовность обратного: только они становятся user_input.
    heavier = copy.deepcopy(windy)
    heavier["forward"]["weight_kg"] = 4.5
    heavier["return_cargo"]["ready_after_min"] = 55
    resp = real_api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": heavier})
    saved = _provenance(resp.json()["scenarios"][1])
    assert saved["forward.weight_kg"] == "user_input" and saved["return_cargo.ready_s"] == "user_input"
    assert saved["forward.units"] == "synthetic" and saved["return_cargo.weight_kg"] == "synthetic"

    # Повторное сохранение тех же входов не меняет метки.
    resp = real_api.put(f"/api/orders/{oid}/scenarios/{cautious['id']}", json={"inputs": heavier})
    assert _provenance(resp.json()["scenarios"][1]) == saved
    # Базовый сценарий не затронут.
    assert real_api.get(f"/api/orders/{oid}").json()["scenarios"][0]["result"] == base["result"]


def test_recalculating_base_keeps_provenance_of_unchanged_cargo(real_api: TestClient) -> None:
    demo = next(o for o in real_api.get("/api/orders").json() if o["is_demo"])
    base = real_api.get(f"/api/orders/{demo['id']}").json()["scenarios"][0]
    inputs = copy.deepcopy(base["inputs"])
    inputs["forward"]["units"] = 3
    resp = real_api.post(f"/api/orders/{demo['id']}/calculate", json={"inputs": inputs})
    assert resp.status_code == 200, resp.text
    saved = _provenance(resp.json()["scenarios"][0])
    assert saved["forward.units"] == "user_input"
    assert saved["forward.weight_kg"] == "synthetic" and saved["return_cargo.weight_kg"] == "synthetic"


def test_user_order_cargo_stays_user_input(real_api: TestClient, inputs: dict[str, Any]) -> None:
    detail = create(real_api, inputs)
    base = detail["scenarios"][0]
    assert _provenance(base)["forward.weight_kg"] == "user_input"
    cautious = real_api.post(f"/api/orders/{detail['id']}/scenarios").json()["scenarios"][1]
    assert _provenance(cautious)["forward.weight_kg"] == "user_input"
