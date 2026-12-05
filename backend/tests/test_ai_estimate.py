"""Оценка DeepSeek по набору: клиент, состояния провайдера, проверка ответа, сохранение, базовый расчёт без модели."""

from collections.abc import Iterator
import copy
import json
import logging
from pathlib import Path
from statistics import fmean
from typing import Any

from fastapi.testclient import TestClient
import httpx
import pytest

from app.config import Settings, load_settings
from app.main import create_app
from app.services import deepseek_client
from tests.conftest import SCENARIO_CLOCK
from tests.deepseek_stub import FakeDeepSeek, StubServer, completion

SECRET = "sk-test-secret-0123456789"
DEMO = json.loads((Path(__file__).resolve().parents[1] / "app/data/seed/demo_order.json").read_text(encoding="utf-8"))


def deepseek_settings(tmp_path: Path, **over: Any) -> Settings:
    base: dict[str, Any] = dict(
        db_path=tmp_path / "ai.db",
        routing_mode="off",
        scenario_clock=SCENARIO_CLOCK,
        deepseek_base_url="https://deepseek.test/compatible-mode/v1",
        deepseek_api_key=SECRET,
        deepseek_model="deepseek-test",
        deepseek_timeout_s=2.0,
    )
    base.update(over)
    return Settings(**base)


def make_client(settings: Settings, fake: FakeDeepSeek | None) -> TestClient:
    app = create_app(settings)
    app.state.deepseek_transport = fake.transport if fake else None
    return TestClient(app)


def inputs(**patch: Any) -> dict[str, Any]:
    data = copy.deepcopy(DEMO["inputs"])
    data["return_cargo"] = None
    data["infrastructure"]["charging_site"] = "yes"
    data.update(patch)
    return data


def honest(body: dict[str, Any]) -> dict[str, Any]:
    """Модель, которая честно усредняет переданные записи."""
    ctx = json.loads(body["messages"][-1]["content"])
    recs = [r for r in ctx["model_scenarios"] if r["cost_rub"] is not None]
    return completion(
        {
            "cost_rub": fmean(r["cost_rub"] for r in recs),
            "delivery_duration_s": fmean(r["delivery_duration_s"] for r in recs),
            "usable_range_m": fmean(r["usable_range_m"] for r in recs),
            "used_record_ids": [r["id"] for r in recs],
            "explanation": "Среднее по похожим модельным сценариям.",
            "limitations": ["Набор модельный"],
            "missing_data": [],
        }
    )


@pytest.fixture
def fake() -> FakeDeepSeek:
    return FakeDeepSeek(honest)


@pytest.fixture
def client(tmp_path: Path, fake: FakeDeepSeek) -> Iterator[TestClient]:
    with make_client(deepseek_settings(tmp_path), fake) as c:
        yield c


# ── Клиент и настройки ──────────────────────────────────────────────────


def test_settings_from_env_file_and_key_hidden(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("DEEPSEEK_BASE_URL", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_TIMEOUT_S", "DEEPSEEK_RESPONSE_FORMAT"):
        monkeypatch.delenv(name, raising=False)
    env = tmp_path / ".env.local"
    env.write_text(f'DEEPSEEK_BASE_URL=https://x.test/v1\nDEEPSEEK_API_KEY="{SECRET}"\nDEEPSEEK_MODEL=deepseek-chat\nDEEPSEEK_TIMEOUT_S=12\n')
    s = load_settings(env)
    assert (s.deepseek_base_url, s.deepseek_api_key, s.deepseek_model, s.deepseek_timeout_s) == ("https://x.test/v1", SECRET, "deepseek-chat", 12)
    assert SECRET not in repr(s)
    monkeypatch.setenv("DEEPSEEK_MODEL", "deepseek-max")
    assert load_settings(env).deepseek_model == "deepseek-max"


def test_deepseek_defaults_need_only_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("DEEPSEEK_BASE_URL", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_TIMEOUT_S", "DEEPSEEK_RESPONSE_FORMAT"):
        monkeypatch.delenv(name, raising=False)
    env = tmp_path / ".env.local"
    s = load_settings(env)
    assert (s.deepseek_base_url, s.deepseek_model, s.deepseek_api_key) == ("https://api.deepseek.com", "deepseek-chat", None)
    assert deepseek_client.missing_settings(s) == ["DEEPSEEK_API_KEY"]
    env.write_text(f"DEEPSEEK_API_KEY={SECRET}\n")
    assert deepseek_client.missing_settings(load_settings(env)) == []


def test_prompts_mention_json_for_json_mode(client: TestClient, fake: FakeDeepSeek) -> None:
    # JSON-режим DeepSeek требует слово «json» в запросе.
    client.post("/api/ai/estimates", json={"inputs": inputs()})
    assert "json" in fake.requests[0]["messages"][0]["content"]


def test_status_402_message_is_clear(tmp_path: Path) -> None:
    fake = FakeDeepSeek(lambda _b: httpx.Response(402, json={"error": {"message": "Insufficient Balance"}}))
    with make_client(deepseek_settings(tmp_path), fake) as c:
        est = c.post("/api/ai/estimates", json={"inputs": inputs()}).json()
    assert est["status"] == "unavailable" and "недостаточно средств" in est["status_message"]


def test_status_never_returns_key(client: TestClient) -> None:
    body = client.get("/api/ai/status").json()
    assert body["configured"] is True and body["model"] == "deepseek-test" and body["provider_host"] == "deepseek.test"
    assert SECRET not in json.dumps(body)


def test_not_configured_state(tmp_path: Path) -> None:
    with make_client(Settings(db_path=tmp_path / "n.db", routing_mode="off", scenario_clock=SCENARIO_CLOCK), None) as c:
        status = c.get("/api/ai/status").json()
        assert status["configured"] is False and set(status["missing"]) == {"DEEPSEEK_BASE_URL", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL"}
        est = c.post("/api/ai/estimates", json={"inputs": inputs()}).json()
        assert est["status"] == "not_configured" and est["estimate"]["cost_rub"] is None
        assert est["usable_in_calculation"] is False
        # Базовый расчёт доступен без модели (п. 12).
        calc = c.post("/api/calculate", json=inputs())
        assert calc.status_code == 200 and calc.json()["vehicles"]["drone"]["status"] == "pass"


def test_request_shape_json_mode_and_auth(client: TestClient, fake: FakeDeepSeek) -> None:
    client.post("/api/ai/estimates", json={"inputs": inputs()})
    body, headers = fake.requests[0], fake.headers[0]
    assert body["model"] == "deepseek-test" and body["response_format"] == {"type": "json_object"}
    assert headers["authorization"] == f"Bearer {SECRET}"
    sent = json.dumps(body, ensure_ascii=False)
    # Только нужный контекст: без названий точек, без ставки простоя и чужих заявок.
    assert "Северная" not in sent and "downtime_rate" not in sent


@pytest.mark.parametrize(
    ("response", "status"),
    [
        (httpx.Response(503, json={"error": {"message": "down"}}), "unavailable"),
        (httpx.Response(401, json={"error": {"message": f"bad key {SECRET}"}}), "unavailable"),
        (httpx.Response(402, json={"error": {"message": "Insufficient Balance"}}), "unavailable"),
        (httpx.Response(200, json=completion("это не JSON")), "invalid_response"),
        (httpx.Response(200, json={"choices": []}), "invalid_response"),
        (httpx.Response(200, json=completion({"cost_rub": "дорого", "used_record_ids": []})), "invalid_response"),
    ],
)
def test_provider_failures(tmp_path: Path, response: httpx.Response, status: str, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    with make_client(deepseek_settings(tmp_path), FakeDeepSeek(lambda _b: response)) as c:
        est = c.post("/api/ai/estimates", json={"inputs": inputs()}).json()
    assert est["status"] == status and est["estimate"] == {"cost_rub": None, "delivery_duration_s": None, "usable_range_m": None}
    assert est["usable_in_calculation"] is False and est["status_message"]
    assert SECRET not in json.dumps(est) and SECRET not in caplog.text


def test_timeout_and_unreachable_via_real_http(tmp_path: Path) -> None:
    with StubServer({"cost_rub": None}, delay_s=1.5) as srv:
        s = deepseek_settings(tmp_path, deepseek_base_url=srv.base_url, deepseek_timeout_s=0.3)
        with pytest.raises(deepseek_client.DeepSeekError) as e:
            deepseek_client.chat_json(s, [{"role": "user", "content": "x"}])
        assert e.value.status == "timeout"
    s = deepseek_settings(tmp_path, deepseek_base_url="http://127.0.0.1:9/v1")
    with pytest.raises(deepseek_client.DeepSeekError) as e:
        deepseek_client.chat_json(s, [{"role": "user", "content": "x"}])
    assert e.value.status == "unavailable"


def test_real_http_stub_success(tmp_path: Path) -> None:
    with StubServer({"ok": True}) as srv:
        reply = deepseek_client.chat_json(deepseek_settings(tmp_path, deepseek_base_url=srv.base_url), [{"role": "user", "content": "x"}])
        assert reply.data == {"ok": True} and reply.model == "deepseek-test"
        assert srv.auth == [f"Bearer {SECRET}"] and srv.received[0]["response_format"] == {"type": "json_object"}


def test_fenced_json_is_accepted() -> None:
    assert deepseek_client.parse_json_content('```json\n{"a": 1}\n```') == {"a": 1}


# ── Оценка ──────────────────────────────────────────────────────────────


def test_estimate_ok_traceable_and_saved(client: TestClient, fake: FakeDeepSeek) -> None:
    r = client.post("/api/ai/estimates", json={"inputs": inputs()})
    assert r.status_code == 201
    est = r.json()
    assert est["status"] == "ok" and est["usable_in_calculation"] is True
    ctx = fake.context()
    sent_ids = {x["id"] for x in ctx["model_scenarios"]} | {x["id"] for x in ctx["team_cost_records"]}
    assert set(est["used_record_ids"]) <= sent_ids and est["used_record_ids"]
    assert ctx["records_count"] == est["retrieval"]["count"]
    # Расстояние маршрута — геометрия карты, а не модель (п. 8).
    calc = client.post("/api/calculate", json=inputs()).json()
    assert est["route_distance_m"] == pytest.approx(calc["resolved"]["air_route"]["distance_m"])
    # Сравнение: время и стоимость дрона из оценки, простой по правилу ядра.
    rows = {(x["mode"], x["source"]): x for x in est["comparison"]["rows"]}
    ai = rows[("drone", "deepseek_estimate")]
    assert ai["cost_rub"] == pytest.approx(est["estimate"]["cost_rub"])
    assert ai["downtime_min"] == -(-est["estimate"]["delivery_duration_s"] // 60)
    assert ai["downtime_loss_rub"] == ai["downtime_min"] * 10_000
    assert rows[("car", "formula")]["cost_rub"] == calc["vehicles"]["car"]["cost_total_rub"]
    # Сохранено со снимком входа (п. 3/обновление страницы).
    again = client.get(f"/api/ai/estimates/{est['id']}").json()
    assert again == est and again["inputs"]["forward"]["weight_kg"] == 6 and again["model"] == "deepseek-test"



def test_estimate_saved_before_rename_still_reads(client: TestClient, tmp_path: Path) -> None:
    from app.storage import ai_repo
    from app.storage.db import connection

    est = client.post("/api/ai/estimates", json={"inputs": inputs()}).json()
    with connection(tmp_path / "ai.db") as conn:
        conn.execute(
            "UPDATE ai_estimates SET record_json = replace(record_json, '\"deepseek_estimate\"', '\"qwen_estimate\"') WHERE id = ?",
            (est["id"],),
        )
        old = ai_repo.get_estimate(conn, est["id"])
    assert old is not None and old.comparison is not None
    assert {r.source for r in old.comparison.rows} == {"formula", "deepseek_estimate"}


def test_estimate_rejects_unknown_ids(tmp_path: Path) -> None:
    def liar(body: dict[str, Any]) -> dict[str, Any]:
        return completion({"cost_rub": 9000, "delivery_duration_s": 1800, "used_record_ids": ["MS-9999"], "explanation": "x"})

    with make_client(deepseek_settings(tmp_path), FakeDeepSeek(liar)) as c:
        est = c.post("/api/ai/estimates", json={"inputs": inputs()}).json()
    assert est["status"] == "rejected" and est["estimate"]["cost_rub"] is None
    assert "MS-9999" in " ".join(est["validation_issues"]) and est["used_record_ids"] == []


def test_estimate_rejects_out_of_range_value(tmp_path: Path) -> None:
    def inflate(body: dict[str, Any]) -> dict[str, Any]:
        out = honest(body)
        data = json.loads(out["choices"][0]["message"]["content"])
        data["cost_rub"] *= 10
        return completion(data)

    with make_client(deepseek_settings(tmp_path), FakeDeepSeek(inflate)) as c:
        est = c.post("/api/ai/estimates", json={"inputs": inputs()}).json()
    assert est["status"] == "partial"
    assert est["estimate"]["cost_rub"] is None and est["estimate"]["delivery_duration_s"] is not None
    assert est["model_values"]["cost_rub"] is not None
    assert est["usable_in_calculation"] is False


def test_failed_flight_check_is_kept(tmp_path: Path) -> None:
    """П. 11: неблагоприятная погода — дрон не проходит; ответ модели этого не отменяет."""
    adverse = json.loads(json.dumps(inputs()["weather"]))
    adverse.update(preset="adverse", temperature_c=-38, wind_ms=16, precipitation="heavy", visibility_m=800)
    adverse["factors"] = {"drone_speed": 0.8, "drone_range": 0.7, "car_speed": 0.6, "helicopter_speed": 0.9}

    def optimistic(body: dict[str, Any]) -> dict[str, Any]:
        ctx = json.loads(body["messages"][-1]["content"])
        assert ctx["flight_check"]["status"] == "fail"
        rec = ctx["model_scenarios"][0]
        return completion({"cost_rub": None, "delivery_duration_s": None, "usable_range_m": rec["usable_range_m"],
                           "used_record_ids": [rec["id"]], "explanation": "Летим", "limitations": []})

    with make_client(deepseek_settings(tmp_path), FakeDeepSeek(optimistic)) as c:
        est = c.post("/api/ai/estimates", json={"inputs": inputs(weather=adverse)}).json()
        calc = c.post("/api/calculate", json=inputs(weather=adverse)).json()
    assert est["flight_check"]["status"] == "fail" == calc["vehicles"]["drone"]["status"]
    assert est["usable_in_calculation"] is False and est["comparison"] is None
    assert est["flight_check"]["findings"]


def test_estimate_unknown_id_404(client: TestClient) -> None:
    r = client.get("/api/ai/estimates/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
