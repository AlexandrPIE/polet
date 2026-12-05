"""Контракт API этапа 0: работающие маршруты, объявленные заглушки 501, единый формат ошибок, OpenAPI."""

import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.domain import engine
from app.domain.models import AirRoute, CalcInputs, ErrorResponse, Reference
from app.main import create_app
from tests.test_models import demo_inputs

OPENAPI_PATH = Path(__file__).resolve().parents[1] / "openapi.json"

# ARCHITECTURE §12: все маршруты контракта.
CONTRACT_ROUTES = {
    ("get", "/api/health"),
    ("get", "/api/reference"),
    ("get", "/api/routes/air"),
    ("get", "/api/routes/road"),
    ("post", "/api/calculate"),
    ("get", "/api/orders"),
    ("post", "/api/orders"),
    ("get", "/api/orders/{order_id}"),
    ("put", "/api/orders/{order_id}"),
    ("delete", "/api/orders/{order_id}"),
    ("post", "/api/orders/{order_id}/calculate"),
    ("post", "/api/orders/{order_id}/scenarios"),
    ("put", "/api/orders/{order_id}/scenarios/{scenario_id}"),
    ("get", "/api/orders/{order_id}/scenarios/diff"),
    ("post", "/api/orders/{order_id}/simulation"),
    ("get", "/api/simulations/{simulation_id}"),
    ("post", "/api/simulations/{simulation_id}/start"),
    ("post", "/api/simulations/{simulation_id}/pause"),
    ("post", "/api/simulations/{simulation_id}/resume"),
    ("post", "/api/simulations/{simulation_id}/restart"),
    ("post", "/api/simulations/{simulation_id}/connection"),
    # §15: часы, заявки, планы
    ("get", "/api/clock"),
    ("get", "/api/requests"),
    ("post", "/api/requests"),
    ("get", "/api/requests/{request_id}"),
    ("patch", "/api/requests/{request_id}"),
    ("post", "/api/requests/{request_id}/cancel"),
    ("post", "/api/requests/{request_id}/return-candidates"),
    ("get", "/api/requests/{request_id}/return-candidates"),
    ("post", "/api/plans/preview"),
    ("post", "/api/plans"),
    ("get", "/api/plans"),
    ("get", "/api/plans/{plan_id}"),
    ("post", "/api/plans/{plan_id}/cancel"),
    ("post", "/api/plans/{plan_id}/simulation"),
    ("post", "/api/orders/{order_id}/requests"),
    ("post", "/api/demo/reset"),
}

# Схемы §6, §15, которые обязаны попасть в OpenAPI (источник TS-типов).
CONTRACT_SCHEMAS = {
    "ScenarioParams", "LegCargo", "ResolvedParams", "Downtime", "Clock", "RequestCargo", "Request", "RequestRow",
    "RequestCreate", "RequestUpdate", "RequestCancel", "RequestQueue", "RequestRef", "ReturnChoiceEmpty",
    "ReturnChoiceRequest", "ReturnChoiceManual", "ManualReturn", "PlanSelection", "PlanVariantSummary", "PlanVariant",
    "PlanVariants", "PlanComparison", "PlanLateness", "PlanConfirmability", "ReturnCandidate", "ReturnCandidatesRequest",
    "ReturnCandidates", "PlanPreview", "PlanConfirm", "PlanSummary", "PlanDetail", "PlanSimulationCreate",
    "SimulationView", "SimulationSummary", "SimulationRequestState", "ErrorResponse",
}


def assert_error(resp: Any, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body = resp.json()
    ErrorResponse.model_validate(body)
    assert body["error"]["code"] == code
    assert body["error"]["message"]
    return body["error"]


def test_startup_creates_db(settings: Settings, client: TestClient) -> None:
    assert settings.db_path.is_file()


def test_health(client: TestClient) -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["formula_version"] == engine.FORMULA_VERSION == "1.0.0"


def test_reference(client: TestClient) -> None:
    resp = client.get("/api/reference")
    assert resp.status_code == 200
    ref = Reference.model_validate(resp.json())
    assert len(ref.points) == 7
    assert len(ref.vehicles) == 5
    assert ref.defaults.plan_drone_id == "drone-5"
    assert len(ref.weather_presets) == 3
    assert len(ref.comm_zones) == 2
    assert ref.units and ref.sources and ref.cargo_presets
    assert ref.formula_version == "1.0.0"
    # null присутствует явно, а не опускается.
    car = next(v for v in resp.json()["vehicles"] if v["mode"] == "car")
    assert "range_km" in car and car["range_km"] is None
    assert car["weather_limits"] is None


def test_air_route_base_to_pad_north(client: TestClient) -> None:
    resp = client.get("/api/routes/air", params={"origin_id": "base", "destination_id": "pad-north"})
    assert resp.status_code == 200
    route = AirRoute.model_validate(resp.json())
    assert route.distance_m == pytest.approx(11_203.9, abs=0.5)
    assert len(route.comm_segments) == 1
    seg = route.comm_segments[0]
    assert seg.zone_id == "zone-1"
    assert seg.from_fraction == pytest.approx(0.457, abs=0.001)
    assert seg.to_fraction == pytest.approx(0.770, abs=0.001)
    assert resp.json()["geometry"]["coordinates"][0] == [111.772751, 60.358604]


@pytest.mark.parametrize(
    ("dest", "km"),
    [("pad-north", 11.2), ("pad-east", 6.6), ("pad-south", 7.8), ("pad-west", 15.8), ("pad-far", 33.8), ("pad-taiga", 33.7)],
)
def test_air_route_distances_from_base(client: TestClient, dest: str, km: float) -> None:
    resp = client.get("/api/routes/air", params={"origin_id": "base", "destination_id": dest})
    assert round(resp.json()["distance_m"] / 1000, 1) == km


def test_air_route_errors(client: TestClient) -> None:
    err = assert_error(client.get("/api/routes/air", params={"origin_id": "base", "destination_id": "base"}), 422, "validation_error")
    assert err["fields"] == [{"path": "destination_id", "message": "Пункты отправления и назначения должны различаться"}]
    err = assert_error(client.get("/api/routes/air", params={"origin_id": "mars", "destination_id": "base"}), 422, "validation_error")
    assert err["fields"][0]["path"] == "origin_id"
    err = assert_error(client.get("/api/routes/air", params={"origin_id": "base"}), 422, "validation_error")
    assert err["fields"] == [{"path": "destination_id", "message": "Обязательное поле"}]


def test_body_validation_error_format(client: TestClient, reference: Reference) -> None:
    data = demo_inputs(reference)
    data["forward"]["weight_kg"] = 0
    data["forward"]["units"] = 1.5
    err = assert_error(client.post("/api/calculate", json=data), 422, "validation_error")
    assert err["message"] == "Проверьте параметры заявки"
    paths = {f["path"]: f["message"] for f in err["fields"]}
    assert paths == {"forward.weight_kg": "Вес должен быть больше нуля", "forward.units": "Количество должно быть целым числом"}


def test_unknown_route_is_not_found(client: TestClient) -> None:
    assert_error(client.get("/api/nope"), 404, "not_found")


def test_stubs_answer_501_in_error_format(client: TestClient, reference: Reference) -> None:
    inputs = demo_inputs(reference)
    scenario = CalcInputs.model_validate(inputs).scenario_params().model_dump(mode="json")
    selection = {
        "forward": {"id": 101, "version": 1},
        "return_choice": {"kind": "request", "id": 102, "version": 1},
        "mode": "drone",
        "start_at": None,
        "scenario": scenario,
    }
    confirm = selection | {"accept_lateness": False, "idempotency_key": "key-12345678", "fingerprint": "abc"}
    calls = [
        client.get("/api/routes/road", params={"origin_id": "base", "destination_id": "pad-north"}),
        client.post("/api/calculate", json=inputs),
        client.get("/api/orders"),
        client.post("/api/orders", json={"draft": {}}),
        client.get("/api/orders/o1"),
        client.put("/api/orders/o1", json={"title": "Новая"}),
        client.delete("/api/orders/o1"),
        client.post("/api/orders/o1/calculate", json={}),
        client.post("/api/orders/o1/scenarios"),
        client.put("/api/orders/o1/scenarios/s1", json={"inputs": inputs}),
        client.get("/api/orders/o1/scenarios/diff", params={"a": "s1", "b": "s2"}),
        client.post("/api/orders/o1/simulation", json={"scenario_id": "s1", "speedup": 60}),
        client.get("/api/simulations/m1"),
        client.post("/api/simulations/m1/start"),
        client.post("/api/simulations/m1/start", json={"speedup": 120}),
        client.post("/api/simulations/m1/pause"),
        client.post("/api/simulations/m1/resume"),
        client.post("/api/simulations/m1/restart"),
        client.post("/api/simulations/m1/connection", json={"state": "lost"}),
        client.post("/api/requests/101/return-candidates", json={"mode": "drone", "start_at": None, "scenario": scenario}),
        client.get("/api/requests/101/return-candidates", params={"mode": "drone"}),
        client.get(
            "/api/requests/101/return-candidates",
            params={"mode": "car", "drone_id": "drone-5", "start_at": "2026-12-05T09:00:00+09:00", "weather_preset": "cautious"},
        ),
        client.post("/api/plans/preview", json=selection),
        client.post("/api/plans/preview", json=selection | {"return_choice": {"kind": "empty"}}),
        client.post("/api/plans", json=confirm),
        client.get("/api/plans"),
        client.get("/api/plans", params=[("status", "confirmed"), ("status", "in_progress")]),
        client.get("/api/plans/1"),
        client.post("/api/plans/1/cancel"),
        client.post("/api/plans/1/simulation", json={"speedup": 60}),
        client.post("/api/orders/o1/requests"),
        client.post("/api/demo/reset"),
    ]
    for resp in calls:
        err = assert_error(resp, 501, "not_implemented")
        assert "не реализована" in err["message"]


def test_simulation_speedup_validated(client: TestClient) -> None:
    err = assert_error(client.post("/api/orders/o1/simulation", json={"scenario_id": "s1", "speedup": 45}), 422, "validation_error")
    assert err["fields"][0]["path"] == "speedup"


def test_cors(client: TestClient) -> None:
    resp = client.options(
        "/api/reference",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"},
    )
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "http://localhost:5173"
    other = client.get("/api/health", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in other.headers


def test_engine_stub() -> None:
    with pytest.raises(NotImplementedError):
        engine.calculate(None)  # type: ignore[arg-type]


def test_openapi_declares_all_contract_routes(client: TestClient) -> None:
    schema = client.app.openapi()  # type: ignore[attr-defined]
    declared = {(method, path) for path, methods in schema["paths"].items() for method in methods}
    assert declared == CONTRACT_ROUTES
    for path, methods in schema["paths"].items():
        for method, op in methods.items():
            assert op["operationId"], (method, path)
            ok = next(s for s in op["responses"] if s.startswith("2"))
            if ok != "204":
                assert "$ref" in json.dumps(op["responses"][ok]), f"{method} {path}: нет модели ответа"
            if "422" in op["responses"]:
                assert "ErrorResponse" in json.dumps(op["responses"]["422"])
    assert "HTTPValidationError" not in schema["components"]["schemas"]
    missing = CONTRACT_SCHEMAS - set(schema["components"]["schemas"])
    assert not missing, f"нет схем в OpenAPI: {sorted(missing)}"


def test_openapi_file_is_up_to_date(tmp_path: Path) -> None:
    assert OPENAPI_PATH.is_file(), "запустите scripts/export_openapi.py"
    current = create_app(Settings(db_path=tmp_path / "x.db")).openapi()
    on_disk = json.loads(OPENAPI_PATH.read_text(encoding="utf-8"))
    assert on_disk == current, "backend/openapi.json устарел: запустите scripts/export_openapi.py"


def test_plan_stub_bodies_are_validated(client: TestClient, reference: Reference) -> None:
    """Заглушки уже проверяют тела запросов по контракту: ошибки — 422 у поля."""
    scenario = CalcInputs.model_validate(demo_inputs(reference)).scenario_params().model_dump(mode="json")
    selection = {"forward": {"id": 101, "version": 1}, "return_choice": {"kind": "teleport"}, "mode": "drone",
                 "start_at": "2026-12-05T09:00:00", "scenario": scenario}
    err = assert_error(client.post("/api/plans/preview", json=selection), 422, "validation_error")
    paths = {f["path"] for f in err["fields"]}
    assert paths == {"return_choice", "start_at"}
    confirm = selection | {"return_choice": {"kind": "empty"}, "start_at": None, "idempotency_key": "short", "fingerprint": "x"}
    err = assert_error(client.post("/api/plans", json=confirm), 422, "validation_error")
    assert [f["path"] for f in err["fields"]] == ["idempotency_key"]
    err = assert_error(client.get("/api/requests/101/return-candidates", params={"mode": "drone", "start_at": "2026-12-05T09:00"}), 422, "validation_error")
    assert err["fields"][0]["path"] == "start_at"
    assert_error(client.get("/api/plans/abc"), 422, "validation_error")


def test_domain_conflict_codes_are_409() -> None:
    from app.api.errors import STATUS_BY_CODE, conflict, conflict_at

    for code in ("version_conflict", "request_unavailable", "stale_preview", "idempotency_conflict",
                 "lateness_not_accepted", "plan_not_confirmable", "plan_already_started"):
        assert STATUS_BY_CODE[code] == 409  # type: ignore[index]
    exc = conflict_at("request_unavailable", "return_choice", "Заявка № 102 уже назначена другому плану. Обновите список кандидатов")
    assert (exc.status_code, exc.code, exc.fields[0].path) == (409, "request_unavailable", "return_choice")
    assert conflict("Конфликт").code == "conflict"
