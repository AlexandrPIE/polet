"""API очереди заявок (ARCHITECTURE §15.2, §15.3; дополнение §6)."""

from datetime import datetime
from pathlib import Path
import random
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app import main as app_main
from app.config import SCENARIO_TZ, Settings, load_settings
from app.data.reference import RequestSeed
from app.domain.models import Reference, RequestQueue, RequestRow
from app.main import create_app
from app.storage.db import connection
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error


def new_request(**over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "origin_id": "base",
        "destination_id": "pad-east",
        "recipient_unit": None,
        "cargo": {"name": "Запчасти", "kind": "part", "units": 2, "weight_kg": 6, "divisible": True},
        "ready_at": "2026-12-05T09:10:00+09:00",
        "deadline_at": "2026-12-05T11:00:00+09:00",
        "priority": "routine",
        "reason": None,
        "causes_downtime": False,
        "downtime_rate_rub_per_min": None,
    }
    return body | over


def queue_ids(client: TestClient, **params: Any) -> list[int]:
    resp = client.get("/api/requests", params=params)
    assert resp.status_code == 200, resp.text
    return [r["id"] for r in resp.json()["items"]]


def all_ids(client: TestClient) -> list[int]:
    return sorted(queue_ids(client, state=["open", "assigned", "in_transit", "delivered", "cancelled"]))


# ---------------------------------------------------------------------------
# Часы и очередь по умолчанию
# ---------------------------------------------------------------------------


def test_clock(client: TestClient) -> None:
    assert client.get("/api/clock").json() == {
        "now_at": "2026-12-05T09:00:00+09:00",
        "utc_offset_min": 540,
        "fixed": True,
        "label": "Часы сценария · модельное время",
    }


def test_default_queue(client: TestClient) -> None:
    resp = client.get("/api/requests")
    assert resp.status_code == 200
    q = RequestQueue.model_validate(resp.json())
    body = resp.json()
    assert [r["id"] for r in body["items"]] == [101, 102, 104, 103]
    assert body["clock"]["now_at"] == "2026-12-05T09:00:00+09:00"
    assert body["open_count_by_point"] == {
        "base": 4, "pad-north": 2, "pad-east": 0, "pad-south": 2, "pad-west": 0, "pad-far": 0, "pad-taiga": 0
    }
    r101 = body["items"][0]
    assert r101["created_at"] == "2026-12-05T08:40:00+09:00"
    assert r101["ready_at"] == "2026-12-05T09:00:00+09:00"
    assert r101["deadline_at"] == "2026-12-05T09:45:00+09:00"
    assert r101["updated_at"].endswith("+09:00")
    assert (r101["priority"], r101["reason"], r101["causes_downtime"], r101["downtime_rate_rub_per_min"]) == (
        "emergency", "Остановлен насос", True, 10000
    )
    assert (r101["state"], r101["version"], r101["plan_id"], r101["plan_direction"]) == ("open", 1, None, None)
    assert r101["provenance"]["kind"] == "synthetic" and r101["provenance"]["note"]
    assert r101["deadline_delta_s"] == 2700
    r102 = body["items"][1]
    assert (r102["recipient_unit"], r102["cargo"]["kind"], r102["ready_at"], r102["deadline_at"]) == (
        "Лаборатория", "sample", "2026-12-05T09:40:00+09:00", "2026-12-05T10:15:00+09:00"
    )
    # null присутствует явно.
    assert "linked_forward_request_id" in r101 and r101["linked_forward_request_id"] is None
    assert len(q.items) == 4


def test_filters(client: TestClient) -> None:
    assert queue_ids(client, point_id="pad-north") == [101, 102]
    assert queue_ids(client, point_id="pad-south") == [104, 103]
    assert queue_ids(client, priority=["routine"]) == [104, 103]
    assert queue_ids(client, priority=["emergency", "urgent"]) == [101, 102]
    assert queue_ids(client, point_id="pad-west") == []
    assert queue_ids(client, state=["cancelled"]) == []
    counts = client.get("/api/requests", params={"point_id": "pad-north"}).json()["open_count_by_point"]
    assert (counts["base"], counts["pad-north"], counts["pad-south"]) == (2, 2, 0)
    err = assert_error(client.get("/api/requests", params={"point_id": "mars"}), 422, "validation_error")
    assert err["fields"][0]["path"] == "point_id"
    err = assert_error(client.get("/api/requests", params={"state": "lost"}), 422, "validation_error")
    assert err["fields"][0]["path"].startswith("state")


# ---------------------------------------------------------------------------
# Создание
# ---------------------------------------------------------------------------


def test_create(client: TestClient) -> None:
    resp = client.post("/api/requests", json=new_request(recipient_unit="  Склад  ", reason="  "))
    assert resp.status_code == 201, resp.text
    row = RequestRow.model_validate(resp.json())
    body = resp.json()
    assert row.id == 105
    assert (body["version"], body["state"], body["created_at"]) == (1, "open", "2026-12-05T09:00:00+09:00")
    assert (body["recipient_unit"], body["reason"]) == ("Склад", None)
    assert body["provenance"]["kind"] == "user_input"
    assert body["deadline_delta_s"] == 2 * 3600
    assert client.get("/api/requests/105").json() == body
    assert client.post("/api/requests", json=new_request()).json()["id"] == 106
    assert queue_ids(client) == [101, 102, 104, 105, 106, 103]


def test_other_offset_normalized(client: TestClient) -> None:
    body = client.post(
        "/api/requests", json=new_request(ready_at="2026-12-05T00:30:00Z", deadline_at="2026-12-05T04:00:00+01:00")
    ).json()
    assert (body["ready_at"], body["deadline_at"]) == ("2026-12-05T09:30:00+09:00", "2026-12-05T12:00:00+09:00")


def test_created_in_any_order_sorted_like_seeds(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    """Дополнение §6: четыре заявки примера, созданные в произвольном порядке, → 101, 102, 104, 103."""
    monkeypatch.setattr(app_main, "load_request_seeds", lambda reference: [])
    examples = {
        "101": new_request(destination_id="pad-north", cargo={"name": "Датчик давления", "kind": "part", "units": 1, "weight_kg": 4, "divisible": False},
                           ready_at="2026-12-05T09:00:00+09:00", deadline_at="2026-12-05T09:45:00+09:00", priority="emergency",
                           reason="Остановлен насос", causes_downtime=True, downtime_rate_rub_per_min=10000),
        "102": new_request(origin_id="pad-north", destination_id="base", recipient_unit="Лаборатория",
                           cargo={"name": "Пробы нефти", "kind": "sample", "units": 1, "weight_kg": 2, "divisible": False},
                           ready_at="2026-12-05T09:40:00+09:00", deadline_at="2026-12-05T10:15:00+09:00", priority="urgent"),
        "103": new_request(destination_id="pad-south", cargo={"name": "Расходные материалы", "kind": "consumable", "units": 1, "weight_kg": 3, "divisible": True},
                           ready_at="2026-12-05T09:00:00+09:00", deadline_at="2026-12-05T12:00:00+09:00"),
        "104": new_request(origin_id="pad-south", destination_id="base", recipient_unit="Лаборатория",
                           cargo={"name": "Пробы пластовой воды", "kind": "sample", "units": 1, "weight_kg": 1, "divisible": False},
                           ready_at="2026-12-05T09:00:00+09:00", deadline_at="2026-12-05T11:00:00+09:00"),
    }
    order = list(examples)
    random.Random(3).shuffle(order)
    order = ["103", "104", "102", "101"] if order == ["101", "102", "103", "104"] else order
    with TestClient(create_app(settings)) as client:
        assert queue_ids(client) == []
        id_to_label = {client.post("/api/requests", json=examples[label]).json()["id"]: label for label in order}
        assert [id_to_label[i] for i in queue_ids(client)] == ["101", "102", "104", "103"]
        assert sorted(id_to_label[i] for i in queue_ids(client, point_id="pad-north")) == ["101", "102"]


@pytest.mark.parametrize(
    ("over", "path", "message"),
    [
        ({"destination_id": "base"}, "destination_id", "Пункты отправления и назначения должны различаться"),
        ({"cargo": {"name": "X", "kind": "part", "units": 1, "weight_kg": 0, "divisible": False}}, "cargo.weight_kg", "Вес должен быть больше нуля"),
        ({"cargo": {"name": "X", "kind": "part", "units": 1.5, "weight_kg": 3, "divisible": False}}, "cargo.units", "Количество должно быть целым числом"),
        ({"cargo": {"name": "X", "kind": "part", "units": 0, "weight_kg": 3, "divisible": False}}, "cargo.units", "Количество — целое число не меньше 1"),
        ({"deadline_at": "2026-12-05T09:10:00+09:00"}, "deadline_at", "Срок должен быть позже готовности"),
        ({"deadline_at": "2026-12-05T08:00:00+09:00"}, "deadline_at", "Срок должен быть позже готовности"),
        ({"priority": "emergency"}, "reason", "Для аварийной заявки укажите причину"),
        ({"priority": "emergency", "reason": "   "}, "reason", "Для аварийной заявки укажите причину"),
        ({"downtime_rate_rub_per_min": 5000}, "downtime_rate_rub_per_min",
         "Ставка простоя указывается только при простое производства; без простоя — пустое значение"),
        ({"causes_downtime": True, "downtime_rate_rub_per_min": -1}, "downtime_rate_rub_per_min", "Ставка простоя не может быть отрицательной"),
        ({"ready_at": "2026-12-05T09:10:00"}, "ready_at", "Укажите время со смещением часового пояса, например 2026-12-05T09:00:00+09:00"),
        ({"deadline_at": "завтра"}, "deadline_at", None),
        ({"origin_id": "mars"}, "origin_id", "Неизвестный пункт отправления: mars"),
        ({"destination_id": "venus"}, "destination_id", "Неизвестный пункт назначения: venus"),
        ({"priority": "vip"}, "priority", None),
        ({"cargo": {"name": "X", "kind": "rocket", "units": 1, "weight_kg": 3, "divisible": False}}, "cargo.kind", None),
    ],
)
def test_create_field_errors_and_no_record(client: TestClient, over: dict[str, Any], path: str, message: str | None) -> None:
    before = all_ids(client)
    err = assert_error(client.post("/api/requests", json=new_request(**over)), 422, "validation_error")
    fields = {f["path"]: f["message"] for f in err["fields"]}
    assert path in fields, fields
    if message is not None:
        assert fields[path] == message
    assert all_ids(client) == before


def test_rate_rules_when_downtime(client: TestClient) -> None:
    unknown = client.post("/api/requests", json=new_request(causes_downtime=True, downtime_rate_rub_per_min=None))
    assert unknown.status_code == 201 and unknown.json()["downtime_rate_rub_per_min"] is None
    zero = client.post("/api/requests", json=new_request(causes_downtime=True, downtime_rate_rub_per_min=0))
    assert zero.status_code == 201 and zero.json()["downtime_rate_rub_per_min"] == 0
    missing = new_request()
    del missing["downtime_rate_rub_per_min"]
    err = assert_error(client.post("/api/requests", json=missing), 422, "validation_error")
    assert err["fields"] == [{"path": "downtime_rate_rub_per_min", "message": "Укажите ставку простоя (null — ставка неизвестна)"}]


def test_ready_before_creation_and_overdue_registered(client: TestClient) -> None:
    body = client.post(
        "/api/requests", json=new_request(ready_at="2026-12-05T07:00:00+09:00", deadline_at="2026-12-05T08:30:00+09:00")
    ).json()
    assert body["state"] == "open"
    assert body["deadline_delta_s"] == -30 * 60  # «Просрочена на 30 мин»
    assert body["id"] in queue_ids(client)


# ---------------------------------------------------------------------------
# Изменение и отмена
# ---------------------------------------------------------------------------


def test_patch(client: TestClient) -> None:
    resp = client.patch("/api/requests/103", json={"expected_version": 1, "priority": "urgent", "reason": "Смена в 11:00"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["version"], body["priority"], body["reason"]) == (2, "urgent", "Смена в 11:00")
    assert body["cargo"]["name"] == "Расходные материалы"  # непереданные поля не меняются
    assert queue_ids(client) == [101, 102, 103, 104]  # срочные: 102 (срок 10:15) раньше 103 (12:00); затем плановая 104
    body = client.patch("/api/requests/103", json={"expected_version": 2, "reason": None}).json()
    assert (body["version"], body["reason"]) == (3, None)
    # Только версия — без изменений, версия не растёт.
    assert client.patch("/api/requests/103", json={"expected_version": 3}).json()["version"] == 3


def test_patch_stale_version(client: TestClient) -> None:
    assert client.patch("/api/requests/104", json={"expected_version": 1, "recipient_unit": "Склад"}).status_code == 200
    err = assert_error(client.patch("/api/requests/104", json={"expected_version": 1, "recipient_unit": "ЦЗЛ"}), 409, "version_conflict")
    assert err["fields"][0]["path"] == "expected_version"
    assert "актуальная версия 2" in err["message"]
    assert client.get("/api/requests/104").json()["recipient_unit"] == "Склад"


def test_patch_validation(client: TestClient) -> None:
    err = assert_error(client.patch("/api/requests/101", json={"expected_version": 1, "reason": ""}), 422, "validation_error")
    assert err["fields"] == [{"path": "reason", "message": "Для аварийной заявки укажите причину"}]
    err = assert_error(client.patch("/api/requests/101", json={"expected_version": 1, "ready_at": "2026-12-05T10:00:00+09:00"}), 422, "validation_error")
    assert err["fields"] == [{"path": "deadline_at", "message": "Срок должен быть позже готовности"}]
    err = assert_error(client.patch("/api/requests/101", json={"expected_version": 1, "destination_id": "base"}), 422, "validation_error")
    assert err["fields"][0]["path"] == "destination_id"
    err = assert_error(client.patch("/api/requests/101", json={"expected_version": 1, "priority": None}), 422, "validation_error")
    assert err["fields"][0]["path"] == "priority"
    err = assert_error(client.patch("/api/requests/101", json={"expected_version": 1, "causes_downtime": False}), 422, "validation_error")
    assert err["fields"][0]["path"] == "downtime_rate_rub_per_min"
    err = assert_error(client.patch("/api/requests/101", json={"priority": "routine"}), 422, "validation_error")
    assert err["fields"] == [{"path": "expected_version", "message": "Укажите ожидаемую версию записи"}]
    assert client.get("/api/requests/101").json()["version"] == 1
    ok = client.patch("/api/requests/101", json={"expected_version": 1, "causes_downtime": False, "downtime_rate_rub_per_min": None})
    assert ok.status_code == 200 and ok.json()["causes_downtime"] is False


def test_not_found(client: TestClient) -> None:
    assert_error(client.get("/api/requests/999"), 404, "not_found")
    assert_error(client.patch("/api/requests/999", json={"expected_version": 1}), 404, "not_found")
    assert_error(client.post("/api/requests/999/cancel", json={"expected_version": 1}), 404, "not_found")
    assert_error(client.get("/api/requests/abc"), 422, "validation_error")


def test_cancel(client: TestClient) -> None:
    err = assert_error(client.post("/api/requests/103/cancel", json={"expected_version": 5}), 409, "version_conflict")
    assert err["fields"][0]["path"] == "expected_version"
    body = client.post("/api/requests/103/cancel", json={"expected_version": 1}).json()
    assert (body["state"], body["version"], body["deadline_delta_s"]) == ("cancelled", 2, None)
    assert queue_ids(client) == [101, 102, 104]
    assert queue_ids(client, state=["cancelled"]) == [103]
    assert queue_ids(client, state=["open", "cancelled"]) == [101, 102, 104, 103]
    assert client.get("/api/requests").json()["open_count_by_point"]["base"] == 3
    err = assert_error(client.post("/api/requests/103/cancel", json={"expected_version": 2}), 409, "request_unavailable")
    assert "отменена" in err["message"]
    assert_error(client.patch("/api/requests/103", json={"expected_version": 2, "reason": "x"}), 409, "request_unavailable")


def _assign_to_plan(settings: Settings, request_id: int, plan_id: int = 1) -> None:
    with connection(settings.db_path) as conn:
        conn.execute(
            "INSERT INTO plans(id, status, mode, vehicle_id, start_at, chosen) "
            "VALUES (?, 'confirmed', 'drone', 'drone-5', '2026-12-05T09:00:00+09:00', 'with_return')",
            (plan_id,),
        )
        conn.execute("INSERT INTO plan_requests(plan_id, request_id, direction) VALUES (?, ?, 'forward')", (plan_id, request_id))
        conn.execute("UPDATE requests SET state = 'assigned', version = version + 1 WHERE id = ?", (request_id,))


def test_assigned_request_cannot_be_changed(client: TestClient, settings: Settings) -> None:
    _assign_to_plan(settings, 101)
    body = client.get("/api/requests/101").json()
    assert (body["state"], body["plan_id"], body["plan_direction"], body["version"]) == ("assigned", 1, "forward", 2)
    assert body["deadline_delta_s"] == 2700  # у назначенной отметка срока остаётся
    err = assert_error(client.patch("/api/requests/101", json={"expected_version": 2, "reason": "x"}), 409, "request_unavailable")
    assert err["message"] == "Заявка № 101 назначена в план № 1. Сначала отмените план № 1"
    assert_error(client.post("/api/requests/101/cancel", json={"expected_version": 2}), 409, "request_unavailable")
    assert queue_ids(client) == [102, 104, 103]
    assert queue_ids(client, state=["open", "assigned"]) == [102, 104, 103, 101]


# ---------------------------------------------------------------------------
# Сиды и часы
# ---------------------------------------------------------------------------


def test_seeds_idempotent_and_user_data_kept(settings: Settings) -> None:
    with TestClient(create_app(settings)) as client:
        client.patch("/api/requests/102", json={"expected_version": 1, "recipient_unit": "Склад"})
        client.post("/api/requests/104/cancel", json={"expected_version": 1})
        assert client.post("/api/requests", json=new_request()).json()["id"] == 105
    with TestClient(create_app(settings)) as client:
        assert all_ids(client) == [101, 102, 103, 104, 105]
        r102 = client.get("/api/requests/102").json()
        assert (r102["recipient_unit"], r102["version"]) == ("Склад", 2)
        assert client.get("/api/requests/104").json()["state"] == "cancelled"
        assert client.post("/api/requests", json=new_request()).json()["id"] == 106
    with connection(settings.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM requests WHERE seed_key IS NOT NULL").fetchone()[0] == 4


def test_clock_stored_on_first_start_and_override(tmp_path: Path) -> None:
    db = tmp_path / "clock.db"
    first = Settings(db_path=db, routing_mode="off", scenario_clock=datetime(2026, 12, 1, 9, 0, tzinfo=SCENARIO_TZ))
    with TestClient(create_app(first)) as client:
        assert client.get("/api/clock").json()["now_at"] == "2026-12-01T09:00:00+09:00"
    # Без переопределения — часы из БД, не сегодняшняя дата.
    with TestClient(create_app(Settings(db_path=db, routing_mode="off"))) as client:
        assert client.get("/api/clock").json()["now_at"] == "2026-12-01T09:00:00+09:00"
        assert client.get("/api/requests/101").json()["deadline_delta_s"] == 2700
    # Переопределение действует, но сохранённое значение не меняет.
    other = Settings(db_path=db, routing_mode="off", scenario_clock=datetime.fromisoformat("2026-12-01T01:00:00+00:00"))
    with TestClient(create_app(other)) as client:
        assert client.get("/api/clock").json()["now_at"] == "2026-12-01T10:00:00+09:00"
        assert client.get("/api/requests/101").json()["deadline_delta_s"] == -900
    with connection(db) as conn:
        assert conn.execute("SELECT value FROM meta WHERE key = 'scenario_clock'").fetchone()[0] == "2026-12-01T09:00:00+09:00"


def test_default_clock_is_today_0900(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(db_path=tmp_path / "d.db", routing_mode="off"))) as client:
        now_at = datetime.fromisoformat(client.get("/api/clock").json()["now_at"])
    assert now_at.utcoffset() is not None and now_at.utcoffset().total_seconds() == 9 * 3600  # type: ignore[union-attr]
    assert (now_at.hour, now_at.minute, now_at.second) == (9, 0, 0)
    assert now_at.date() == datetime.now(SCENARIO_TZ).date()


def test_scenario_clock_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SCENARIO_CLOCK", "2026-12-05T00:00:00Z")
    assert load_settings().scenario_clock == SCENARIO_CLOCK
    monkeypatch.setenv("SCENARIO_CLOCK", "2026-12-05T09:00:00")
    with pytest.raises(ValueError, match="смещение"):
        load_settings()


def test_seed_to_create_uses_clock_offsets(reference: Reference) -> None:
    seed = RequestSeed.model_validate(
        {"id": 1, "seed_key": "k", "origin_id": "base", "destination_id": "pad-north", "recipient_unit": None,
         "cargo": {"name": "Д", "kind": "part", "units": 1, "weight_kg": 4, "divisible": False},
         "created_offset_min": -20, "ready_offset_min": 0, "deadline_offset_min": 45, "priority": "routine",
         "reason": None, "causes_downtime": False, "downtime_rate_rub_per_min": None}
    )
    fields = seed.to_create(SCENARIO_CLOCK)
    assert fields.deadline_at.isoformat() == "2026-12-05T09:45:00+09:00"
    assert seed.at(SCENARIO_CLOCK, seed.created_offset_min).isoformat() == "2026-12-05T08:40:00+09:00"
