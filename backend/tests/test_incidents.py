"""Сообщения о происшествии: запись в очереди сразу, разбор моделью, одна заявка, идемпотентность, сбои."""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
import threading
from typing import Any

from fastapi.testclient import TestClient
import httpx
import pytest

from app.config import Settings
from app.main import create_app
from tests.conftest import SCENARIO_CLOCK
from tests.deepseek_stub import FakeDeepSeek, completion

FULL = (
    "Аварийная: на Северной остановился насос, производство стоит, простой 10 000 рублей в минуту. "
    "Нужен датчик давления, 1 шт, весом 2 кг, отправить с базы снабжения, груз готов сейчас. Доставить до 14:00."
)
PARTIAL = "На Северной остановился насос. Нужен датчик давления весом 2 кг. Доставить до 14:00. На обратном пути можно забрать пробы"


def f(value: Any, evidence: str | None, stated: bool = True) -> dict[str, Any]:
    return {"value": value, "evidence": evidence, "stated": stated}


def full_fields() -> dict[str, Any]:
    return {
        "what_happened": f("Остановился насос на площадке «Северная»", "остановился насос"),
        "site_id": f("pad-north", "на Северной"),
        "origin_id": f("base", "с базы снабжения"),
        "cargo_name": f("Датчик давления", "датчик давления"),
        "cargo_kind": f("part", "датчик давления", stated=False),
        "weight_kg": f(2, "весом 2 кг"),
        "ready": {"is_now": True, "date": None, "time": None, "evidence": "груз готов сейчас", "stated": True},
        "deadline": {"is_now": False, "date": None, "time": "14:00", "evidence": "до 14:00", "stated": True},
        "priority": f("emergency", "Аварийная"),
        "causes_downtime": f(True, "производство стоит"),
        "downtime_rate_rub_per_min": f(10000, "простой 10 000 рублей в минуту"),
        "return_cargo": f(None, None),
    }


def partial_fields() -> dict[str, Any]:
    return {
        "what_happened": f("Остановился насос", "остановился насос"),
        "site_id": f("pad-north", "На Северной"),
        "origin_id": f("base", None, stated=False),  # модель предполагает базу — не подтверждено
        "cargo_name": f("Датчик давления", "датчик давления"),
        "cargo_kind": f("part", None, stated=False),
        "weight_kg": f(5, "весом 2 кг"),  # число не из цитаты — должно стать предположением
        "ready": {"is_now": False, "date": None, "time": None, "evidence": None, "stated": False},
        "deadline": {"is_now": False, "date": None, "time": "14:00", "evidence": "до 14:00", "stated": True},
        "priority": f("emergency", None, stated=False),
        "causes_downtime": f(None, None),
        "downtime_rate_rub_per_min": f(None, None),
        "return_cargo": f("пробы", "забрать пробы"),
    }


def reply(fields: dict[str, Any], questions: list[str] | None = None) -> dict[str, Any]:
    return completion({"fields": fields, "part_suggestions": [], "questions": questions or [], "reply": "Принято."})


class Script:
    """Ответ модели зависит от того, что уже сказал пользователь."""

    def __call__(self, body: dict[str, Any]) -> dict[str, Any]:
        ctx = json.loads(body["messages"][-1]["content"])
        said = " ".join(m["text"] for m in ctx["dialog"] if m["role"] == "user")
        if said.startswith("Аварийная"):
            return reply(full_fields())
        fields = partial_fields()
        if "с базы" in said:
            fields["origin_id"] = f("base", "с базы")
            fields["weight_kg"] = f(2, "весом 2 кг")
        if "готов сейчас" in said:
            fields["ready"] = {"is_now": True, "date": None, "time": None, "evidence": "готов сейчас", "stated": True}
        if "производство стоит" in said:
            fields["causes_downtime"] = f(True, "производство стоит")
            fields["priority"] = f("emergency", "авария")
        return reply(fields, ["Откуда отправить датчик?", "Когда груз будет готов?"])


def deepseek_settings(tmp_path: Path) -> Settings:
    return Settings(
        db_path=tmp_path / "inc.db", routing_mode="off", scenario_clock=SCENARIO_CLOCK,
        deepseek_base_url="https://deepseek.test/v1", deepseek_api_key="sk-secret-incidents", deepseek_model="deepseek-test",
    )


@pytest.fixture
def fake() -> FakeDeepSeek:
    return FakeDeepSeek(Script())


@pytest.fixture
def client(tmp_path: Path, fake: FakeDeepSeek) -> Iterator[TestClient]:
    app = create_app(deepseek_settings(tmp_path))
    app.state.deepseek_transport = fake.transport
    with TestClient(app) as c:
        yield c


def post(client: TestClient, text: str, op: str) -> dict[str, Any]:
    r = client.post("/api/incidents", json={"message": text, "operation_id": op})
    assert r.status_code in (200, 201), r.text
    return r.json()


def open_requests(client: TestClient) -> list[dict[str, Any]]:
    return client.get("/api/requests").json()["items"]


def test_full_message_creates_one_ready_request(client: TestClient) -> None:
    inc = post(client, FULL, "op-full-0001")
    assert inc["status"] == "needs_clarification" and inc["processing"] == "pending"
    done = client.post(f"/api/incidents/{inc['id']}/process").json()
    assert done["status"] == "converted" and done["request_id"] and done["missing"] == []
    req = done["request"]
    assert req["origin_id"] == "base" and req["destination_id"] == "pad-north" and req["incident_id"] == inc["id"]
    assert req["cargo"] == {"name": "Датчик давления", "kind": "part", "units": 1, "weight_kg": 2.0, "divisible": False}
    assert req["deadline_at"] == "2026-12-05T14:00:00+09:00" and req["ready_at"] == "2026-12-05T09:00:00+09:00"
    assert req["priority"] == "emergency" and req["downtime_rate_rub_per_min"] == 10000
    assert req["state"] == "open" and req["provenance"]["kind"] == "user_input"
    assert done["fields"]["deadline_at"]["assumed_date"] is True  # дата принята — показывается
    ids = [r["id"] for r in open_requests(client) if r["incident_id"] == inc["id"]]
    assert ids == [done["request_id"]]
    # Повторная обработка и новое сообщение не создают вторую заявку.
    client.post(f"/api/incidents/{inc['id']}/process", params={"force": True})
    client.post(f"/api/incidents/{inc['id']}/messages", json={"message": "Спасибо", "operation_id": "op-full-0002"})
    client.post(f"/api/incidents/{inc['id']}/process")
    assert [r["id"] for r in open_requests(client) if r["incident_id"] == inc["id"]] == ids


def test_no_places_field_and_divisibility_by_rule(client: TestClient, fake: FakeDeepSeek) -> None:
    """Количество мест не извлекается и не спрашивается; о делении не сказано — груз едет целиком (по правилу)."""
    inc = post(client, FULL, "op-units-0001")
    done = client.post(f"/api/incidents/{inc['id']}/process").json()
    assert "units" not in done["fields"]
    assert done["fields"]["divisible"]["value"] is False and done["fields"]["divisible"]["source"] == "derived"
    assert all(m["field"] != "units" for m in done["missing"])
    assert done["request"]["cargo"]["units"] == 1 and done["request"]["cargo"]["divisible"] is False
    prompt = fake.requests[-1]["messages"]
    assert '"units"' not in prompt[0]["content"] and "количество мест не спрашивай" in prompt[0]["content"]


def test_stated_divisible_cargo_goes_to_request(tmp_path: Path) -> None:
    """Пользователь сказал, что можно частями, — заявка делимая; лишнее поле ``units`` в ответе модели игнорируется."""
    def script(body: dict[str, Any]) -> dict[str, Any]:
        fields = full_fields()
        fields["weight_kg"] = f(12, "весом 2 кг")  # цитата без 12 — предположение, исправит человек
        fields["divisible"] = f(True, "можно частями")
        fields["units"] = f(3, "1 шт")
        return reply(fields)

    app = create_app(deepseek_settings(tmp_path))
    app.state.deepseek_transport = FakeDeepSeek(script).transport
    with TestClient(app) as c:
        inc = post(c, FULL + " Можно частями.", "op-div-0001")
        d = c.post(f"/api/incidents/{inc['id']}/process").json()
        assert d["fields"]["divisible"] == {"value": True, "source": "user_message", "evidence": "можно частями", "note": None}
        assert "units" not in d["fields"] and d["status"] == "needs_clarification"
        out = c.patch(f"/api/incidents/{inc['id']}/fields", json={"expected_version": d["version"], "fields": {"weight_kg": 12}}).json()
        assert out["status"] == "converted"
        assert out["request"]["cargo"] == {"name": "Датчик давления", "kind": "part", "units": 1, "weight_kg": 12.0, "divisible": True}


def test_old_incident_with_places_still_opens(client: TestClient, tmp_path: Path) -> None:
    """Записи, сохранённые с полем количества мест, читаются: поле отбрасывается."""
    inc = post(client, PARTIAL, "op-old-0001")
    conn = sqlite3.connect(tmp_path / "inc.db")
    raw = json.loads(conn.execute("SELECT fields_json FROM incidents WHERE id = ?", (inc["id"],)).fetchone()[0])
    raw["units"] = {"value": 2, "source": "user_message", "evidence": "2 места", "note": None}
    conn.execute("UPDATE incidents SET fields_json = ? WHERE id = ?", (json.dumps(raw), inc["id"]))
    conn.commit()
    conn.close()
    got = client.get(f"/api/incidents/{inc['id']}")
    assert got.status_code == 200 and "units" not in got.json()["fields"]


def test_partial_message_needs_clarification_and_no_invented_values(client: TestClient) -> None:
    inc = post(client, PARTIAL, "op-part-0001")
    # Запись видна в очереди сразу, до модели (п. 2).
    listed = client.get("/api/incidents", params={"status": "needs_clarification"}).json()["items"]
    assert [x["id"] for x in listed] == [inc["id"]]
    d = client.post(f"/api/incidents/{inc['id']}/process").json()
    assert d["status"] == "needs_clarification" and d["request_id"] is None
    fields = d["fields"]
    # П. 7: неподтверждённые обязательные поля не подставляются как сведения пользователя.
    assert fields["origin_id"]["source"] == "model_suggestion"
    assert fields["weight_kg"]["source"] == "model_suggestion"  # 5 кг нет в цитате
    assert fields["ready_at"]["value"] is None
    assert fields["priority"]["source"] == "model_suggestion"
    assert fields["return_cargo"]["value"] == "пробы"
    missing = {m["field"] for m in d["missing"]}
    assert {"origin_id", "weight_kg", "ready_at", "priority", "causes_downtime"} <= missing
    assert open_requests(client) and all(r["incident_id"] is None for r in open_requests(client))
    # Вопросы модели не дублируются в сообщении: их задаёт строка ввода по одному полю.
    assistant = [m["text"] for m in d["messages"] if m["role"] == "assistant"]
    assert assistant == ["Принято."]


def test_dialog_completes_one_incident_and_survives_reload(client: TestClient, tmp_path: Path) -> None:
    inc = post(client, PARTIAL, "op-dlg-0001")
    client.post(f"/api/incidents/{inc['id']}/process")
    for i, text in enumerate(["Отправить с базы, груз готов сейчас", "Это авария, производство стоит"], start=2):
        r = client.post(f"/api/incidents/{inc['id']}/messages", json={"message": text, "operation_id": f"op-dlg-000{i}"})
        assert r.status_code == 201
        d = client.post(f"/api/incidents/{inc['id']}/process").json()
    assert d["status"] == "converted" and d["request"]["cargo"]["weight_kg"] == 2
    assert d["request"]["downtime_rate_rub_per_min"] is None  # ставку не называли — «Нет данных», не ноль
    assert len(client.get("/api/incidents").json()["items"]) == 1
    # «Обновление страницы»: новое приложение на той же базе (п. 3).
    app = create_app(deepseek_settings(tmp_path))
    with TestClient(app) as c2:
        again = c2.get(f"/api/incidents/{inc['id']}").json()
    roles = [m["role"] for m in again["messages"]]
    assert roles.count("user") == 3 and roles[-1] == "system" and again["request_id"] == d["request_id"]


def test_repeat_and_parallel_do_not_duplicate(client: TestClient, fake: FakeDeepSeek) -> None:
    a = post(client, FULL, "op-rep-0001")
    b = post(client, FULL, "op-rep-0001")
    assert a["id"] == b["id"] and len(b["messages"]) == 1
    conflict = client.post("/api/incidents", json={"message": "другое", "operation_id": "op-rep-0001"})
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "idempotency_conflict"
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(lambda _: client.post(f"/api/incidents/{a['id']}/process", params={"force": True}).json(), range(4)))
    assert {r["request_id"] for r in results} == {results[0]["request_id"]}
    assert len([r for r in open_requests(client) if r["incident_id"] == a["id"]]) == 1


def test_parallel_message_repeat(client: TestClient) -> None:
    inc = post(client, PARTIAL, "op-par-0001")
    body = {"message": "Отправить с базы", "operation_id": "op-par-0002"}
    with ThreadPoolExecutor(4) as pool:
        codes = list(pool.map(lambda _: client.post(f"/api/incidents/{inc['id']}/messages", json=body).status_code, range(4)))
    assert sorted(codes) == [200, 200, 200, 201]
    msgs = client.get(f"/api/incidents/{inc['id']}").json()["messages"]
    assert [m["text"] for m in msgs].count("Отправить с базы") == 1


@pytest.mark.parametrize(
    ("response", "status"),
    [(httpx.Response(503, json={}), "unavailable"), (httpx.Response(200, json=completion("не json")), "invalid_response")],
)
def test_model_failure_keeps_message_and_retry_works(tmp_path: Path, response: httpx.Response, status: str) -> None:
    state = {"fail": True}

    def flaky(body: dict[str, Any]) -> Any:
        return response if state["fail"] else Script()(body)

    app = create_app(deepseek_settings(tmp_path))
    app.state.deepseek_transport = FakeDeepSeek(flaky).transport
    with TestClient(app) as c:
        inc = post(c, FULL, "op-fail-0001")
        d = c.post(f"/api/incidents/{inc['id']}/process").json()
        assert d["processing"] == "failed" and d["last_error"]["status"] == status
        assert d["messages"][0]["text"] == FULL and d["status"] == "needs_clarification"
        assert "sk-secret" not in json.dumps(d)
        state["fail"] = False
        ok = c.post(f"/api/incidents/{inc['id']}/process").json()
        assert ok["processing"] == "done" and ok["status"] == "converted" and ok["last_error"] is None


def test_not_configured_keeps_record(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(db_path=tmp_path / "nc.db", routing_mode="off", scenario_clock=SCENARIO_CLOCK))) as c:
        inc = post(c, PARTIAL, "op-nc-00001")
        d = c.post(f"/api/incidents/{inc['id']}/process").json()
        assert d["last_error"]["status"] == "not_configured" and d["provider"]["configured"] is False
        assert c.get("/api/incidents").json()["items"][0]["id"] == inc["id"]


def test_human_corrections_convert_and_are_kept(client: TestClient) -> None:
    inc = post(client, PARTIAL, "op-hum-0001")
    d = client.post(f"/api/incidents/{inc['id']}/process").json()
    patch = {
        "origin_id": "base", "weight_kg": 2, "ready_at": "2026-12-05T09:30:00+09:00", "priority": "emergency",
        "causes_downtime": True, "deadline_at": "2026-12-05T14:00:00+09:00",
    }
    stale = client.patch(f"/api/incidents/{inc['id']}/fields", json={"expected_version": 1, "fields": patch})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "version_conflict"
    r = client.patch(f"/api/incidents/{inc['id']}/fields", json={"expected_version": d["version"], "fields": patch})
    out = r.json()
    assert r.status_code == 200 and out["status"] == "converted"
    assert out["fields"]["origin_id"]["source"] == "human_confirmed"
    assert out["fields"]["deadline_at"]["assumed_date"] is False
    assert out["request"]["ready_at"] == "2026-12-05T09:30:00+09:00"
    # Заявку из происшествия нельзя спланировать как неполную: она уже обычная открытая заявка.
    again = client.patch(f"/api/incidents/{inc['id']}/fields", json={"expected_version": out["version"], "fields": {"weight_kg": 3}})
    assert again.status_code == 409


def test_existing_database_keeps_user_data(tmp_path: Path) -> None:
    """П. 13: база, созданная без новых таблиц, открывается; пользовательская заявка на месте."""
    settings = deepseek_settings(tmp_path)
    with TestClient(create_app(settings)) as c:
        body = {
            "origin_id": "base", "destination_id": "pad-south", "cargo": {"name": "Фильтр", "kind": "part", "units": 1,
            "weight_kg": 1.5, "divisible": False}, "ready_at": "2026-12-05T09:00:00+09:00",
            "deadline_at": "2026-12-05T12:00:00+09:00", "priority": "routine", "causes_downtime": False,
            "downtime_rate_rub_per_min": None,
        }
        created = c.post("/api/requests", json=body).json()
    conn = sqlite3.connect(settings.db_path)
    conn.executescript("DROP TABLE incident_messages; DROP TABLE incidents; DROP TABLE ai_estimates;")
    conn.close()
    app = create_app(settings)
    app.state.deepseek_transport = FakeDeepSeek(Script()).transport
    with TestClient(app) as c:
        row = c.get(f"/api/requests/{created['id']}").json()
        assert row["cargo"]["name"] == "Фильтр" and row["incident_id"] is None
        inc = post(c, FULL, "op-mig-0001")
        assert c.post(f"/api/incidents/{inc['id']}/process").json()["status"] == "converted"


def test_demo_reset_clears_incidents(client: TestClient) -> None:
    inc = post(client, FULL, "op-rst-0001")
    client.post(f"/api/incidents/{inc['id']}/process")
    assert client.post("/api/demo/reset").status_code == 200
    assert client.get("/api/incidents").json()["items"] == []


def test_time_resolution_rules() -> None:
    from app.services.incidents import resolve_time

    clock = SCENARIO_CLOCK
    t, assumed, backed, _ = resolve_time({"time": "08:00", "evidence": "до 8:00"}, clock, deadline=True, user_texts=["до 8:00"])
    assert t is not None and t.isoformat() == "2026-12-06T08:00:00+09:00" and assumed and backed
    t, assumed, _, _ = resolve_time({"time": "14:00", "date": "2026-12-06", "evidence": "завтра до 14:00"}, clock,
                                    deadline=True, user_texts=["завтра до 14:00"])
    assert t is not None and t.isoformat() == "2026-12-06T14:00:00+09:00" and not assumed
    t, assumed, _, _ = resolve_time({"time": "14:00", "date": "2026-12-09", "evidence": "до 14:00"}, clock,
                                    deadline=True, user_texts=["до 14:00"])
    assert t is not None and t.date().isoformat() == "2026-12-05" and assumed  # дату модель придумала — не принимаем
