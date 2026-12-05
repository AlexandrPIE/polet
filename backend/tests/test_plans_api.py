"""API планов рейсов (ARCHITECTURE §15.5, §15.6, §15.8; дополнение §6): кандидаты, предпросмотр, подтверждение,
список, чтение, отмена. Временная БД, часы 09:00+09:00, сеть не используется."""

from collections.abc import Iterator
from pathlib import Path
import sqlite3
import threading
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.api.errors import ApiError
from app.config import Settings
from app.data.reference import point_by_id
from app.domain.models import PlanDetail, PlanPreview, PlanSummary, Reference, ReturnCandidates
from app.main import create_app
from app.services import plans as plans_service
from app.services import resolve
from app.storage import plans_repo, requests_repo
from app.storage.db import connection
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error
from tests.test_requests_api import new_request

SEC = 0.1
RUB = 0.01


def iso(hh: int, mm: int) -> str:
    return SCENARIO_CLOCK.replace(hour=hh, minute=mm).isoformat()


@pytest.fixture
def cache_settings(tmp_path: Path) -> Settings:
    """Как на живом сервере: дорожные маршруты — только из снимка в репозитории."""
    return Settings(db_path=tmp_path / "plans.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def api(cache_settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(cache_settings)) as c:
        yield c


def scenario(reference: Reference, origin_id: str = "base", destination_id: str = "pad-north", **infra: Any) -> dict[str, Any]:
    origin = point_by_id(reference, origin_id)
    destination = point_by_id(reference, destination_id)
    assert origin is not None and destination is not None
    # Контрольный сценарий §15.8 посчитан по прямой линии: обход зон без связи (умолчание) убран.
    air = resolve.air_route_for(reference, origin, destination).model_copy(update={"detour": None})
    sc = plans_service.default_scenario(reference, origin, destination, air)
    data = sc.model_dump(mode="json")
    data["infrastructure"] |= infra
    return data


def selection(
    reference: Reference, *, forward: tuple[int, int] = (101, 1), ret: dict[str, Any] | None = None, **over: Any
) -> dict[str, Any]:
    body = {
        "forward": {"id": forward[0], "version": forward[1]},
        "return_choice": ret if ret is not None else {"kind": "request", "id": 102, "version": 1},
        "mode": "drone",
        "start_at": None,
        "scenario": scenario(reference),
    }
    return body | over


def preview(client: TestClient, body: dict[str, Any]) -> dict[str, Any]:
    resp = client.post("/api/plans/preview", json=body)
    assert resp.status_code == 200, resp.text
    PlanPreview.model_validate(resp.json())
    return resp.json()


def confirm_body(prev: dict[str, Any], key: str = "confirm-key-1", **over: Any) -> dict[str, Any]:
    body = dict(prev["selection"]) | {"accept_lateness": False, "idempotency_key": key, "fingerprint": prev["fingerprint"]}
    return body | over


def confirm(client: TestClient, body: dict[str, Any], status: int = 201) -> dict[str, Any]:
    resp = client.post("/api/plans", json=body)
    assert resp.status_code == status, resp.text
    PlanDetail.model_validate(resp.json())
    return resp.json()


def req(client: TestClient, rid: int) -> dict[str, Any]:
    resp = client.get(f"/api/requests/{rid}")
    assert resp.status_code == 200, resp.text
    return resp.json()


def patch(client: TestClient, rid: int, **fields: Any) -> dict[str, Any]:
    resp = client.patch(f"/api/requests/{rid}", json={"expected_version": req(client, rid)["version"], **fields})
    assert resp.status_code == 200, resp.text
    return resp.json()


def manual_return(**over: Any) -> dict[str, Any]:
    body = {
        "recipient_unit": "Лаборатория",
        "cargo": {"name": "Керн", "kind": "sample", "units": 1, "weight_kg": 1.5, "divisible": False},
        "ready_at": iso(9, 20),
        "deadline_at": iso(11, 0),
        "priority": "routine",
        "reason": None,
        "causes_downtime": False,
        "downtime_rate_rub_per_min": None,
    }
    return {"kind": "manual", "request": body | over}


def db_dump(settings: Settings) -> list[str]:
    conn = sqlite3.connect(settings.db_path)
    try:
        return list(conn.iterdump())
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Контрольный сценарий §15.8
# ---------------------------------------------------------------------------


def test_control_scenario_preview(api: TestClient, reference: Reference) -> None:
    p = preview(api, selection(reference))
    assert p["vehicle_id"] == "drone-5" and p["formula_version"] == "1.0.0"
    assert p["selection"]["start_at"] == iso(9, 0)
    assert (p["forward"]["id"], p["return_request"]["id"]) == (101, 102)
    e = p["variants"]["empty"]["summary"]
    w = p["variants"]["with_return"]["summary"]
    assert p["variants"]["empty"]["kind"] == "empty" and p["variants"]["with_return"]["kind"] == "with_return"
    # датчик передан 09:30 в обоих вариантах
    assert e["forward_delivered_at"] == w["forward_delivered_at"] == iso(9, 30)
    assert e["cycles_count"] == w["cycles_count"] == 1
    # порожний: отправление 09:30, свободен 09:52, 5 200 ₽, пробы остаются на площадке
    assert e["site_departure_at"] == iso(9, 30) and e["vehicle_free_at"] == iso(9, 52)
    assert e["return_wait_s"] == 0 and e["return_delivered_at"] is None and e["return_late_s"] is None
    assert e["cost_total_rub"] == pytest.approx(5_200, abs=RUB)
    # с пробами: ожидание 600 с (09:30–09:40), отправление 09:43, пробы 10:03, свободен 10:05, 6 500 ₽
    assert w["return_wait_s"] == pytest.approx(600, abs=SEC)
    assert (w["return_wait_from_at"], w["return_wait_to_at"]) == (iso(9, 30), iso(9, 40))
    assert w["site_departure_at"] == iso(9, 43)
    assert w["return_delivered_at"] == iso(10, 3) and w["return_late_s"] == 0
    assert w["vehicle_free_at"] == iso(10, 5)
    assert w["cost_total_rub"] == pytest.approx(6_500, abs=RUB)
    for s in (e, w):
        assert s["downtime"] == {"applies": True, "duration_min": 30, "rate_rub_per_min": 10_000, "loss_rub": 300_000}
        assert s["forward_late_s"] == 0
        for key, value in s.items():
            if key.endswith("_at") and value is not None:
                assert value.endswith("+09:00"), key
    assert p["comparison"]["cost_diff_rub"] == pytest.approx(1_300, abs=RUB)
    assert p["comparison"]["occupancy_diff_s"] == pytest.approx(780, abs=SEC)
    assert p["comparison"]["forward_delivery_diff_s"] == pytest.approx(0, abs=SEC)
    # кандидаты: единственный — 102, в срок
    assert [(c["request"]["id"], c["verdict"]) for c in p["candidates"]] == [(102, "on_time")]
    assert p["confirm"] == {"allowed": True, "blockers": [], "lateness": [], "requires_lateness_acceptance": False}
    assert len(p["fingerprint"]) == 64
    # полный расчёт трёх видов транспорта в каждом варианте; маршрут автомобиля — из снимка
    assert p["variants"]["empty"]["result"]["vehicles"]["car"]["status"] == "pass"


def test_preview_repeat_and_reselection_give_same_numbers_and_write_nothing(
    api: TestClient, reference: Reference, cache_settings: Settings
) -> None:
    before = db_dump(cache_settings)
    with_102 = selection(reference)
    empty = selection(reference, ret={"kind": "empty"})
    first = preview(api, with_102)
    seq = [preview(api, b) for b in (empty, with_102, empty, with_102)]
    for p in (seq[1], seq[3]):
        assert p["variants"]["with_return"]["summary"] == first["variants"]["with_return"]["summary"]
        assert p["variants"]["empty"]["summary"] == first["variants"]["empty"]["summary"]
        assert p["comparison"] == first["comparison"]
        assert p["fingerprint"] == first["fingerprint"]
    assert seq[0]["variants"]["with_return"] is None and seq[0]["comparison"] is None
    assert seq[0]["variants"]["empty"]["summary"] == first["variants"]["empty"]["summary"]
    assert seq[0]["fingerprint"] == seq[2]["fingerprint"] != first["fingerprint"]
    assert seq[0]["return_request"] is None
    assert [c["request"]["id"] for c in seq[0]["candidates"]] == [102]  # кандидаты видны и при порожнем выборе
    api.post("/api/requests/101/return-candidates",
             json={"mode": "drone", "start_at": None, "scenario": scenario(reference)})
    assert db_dump(cache_settings) == before


def test_preview_errors(api: TestClient, reference: Reference) -> None:
    err = assert_error(api.post("/api/plans/preview", json=selection(reference, forward=(101, 2))), 409, "version_conflict")
    assert err["fields"][0]["path"] == "forward.version" and "актуальная версия 1" in err["fields"][0]["message"]
    stale_ret = selection(reference, ret={"kind": "request", "id": 102, "version": 5})
    err = assert_error(api.post("/api/plans/preview", json=stale_ret), 409, "version_conflict")
    assert err["fields"][0]["path"] == "return_choice.version"
    err = assert_error(api.post("/api/plans/preview", json=selection(reference, forward=(999, 1))), 404, "not_found")
    assert "№ 999" in err["message"]
    not_counter = selection(reference, ret={"kind": "request", "id": 104, "version": 1})
    err = assert_error(api.post("/api/plans/preview", json=not_counter), 422, "validation_error")
    assert err["fields"][0]["path"] == "return_choice.id" and "№ 104" in err["fields"][0]["message"]
    itself = selection(reference, ret={"kind": "request", "id": 101, "version": 1})
    assert_error(api.post("/api/plans/preview", json=itself), 422, "validation_error")
    bad_drone = selection(reference)
    bad_drone["scenario"]["drone_id"] = "pickup-4x4"
    err = assert_error(api.post("/api/plans/preview", json=bad_drone), 422, "validation_error")
    assert err["fields"][0]["path"] == "scenario.drone_id"
    bad_manual = selection(reference, ret=manual_return(cargo={"name": "Керн", "kind": "sample", "units": 1.5,
                                                               "weight_kg": 0, "divisible": False}))
    err = assert_error(api.post("/api/plans/preview", json=bad_manual), 422, "validation_error")
    assert {f["path"] for f in err["fields"]} == {
        "return_choice.manual.request.cargo.units", "return_choice.manual.request.cargo.weight_kg"
    }


# ---------------------------------------------------------------------------
# Кандидаты (§15.5)
# ---------------------------------------------------------------------------


def test_return_candidates_post_and_get(api: TestClient, reference: Reference) -> None:
    resp = api.post("/api/requests/101/return-candidates", json={"mode": "drone", "start_at": None, "scenario": scenario(reference)})
    assert resp.status_code == 200, resp.text
    body = ReturnCandidates.model_validate(resp.json())
    assert (body.vehicle_id, body.start_at.isoformat(), body.plan_blockers) == ("drone-5", iso(9, 0), [])
    assert body.forward.id == 101 and body.forward.deadline_delta_s == 2_700
    [c] = body.items
    assert (c.request.id, c.verdict, c.late_s) == (102, "on_time", 0)
    assert c.pickup_at is not None and c.pickup_at.isoformat() == iso(9, 40)
    assert c.delivered_at is not None and c.delivered_at.isoformat() == iso(10, 3)
    assert c.cost_diff_rub == pytest.approx(1_300, abs=RUB) and c.occupancy_diff_s == pytest.approx(780, abs=SEC)

    # Без условий — условия по умолчанию сервера: для base → pad-north это обход зоны без связи
    default = api.get("/api/requests/101/return-candidates", params={"mode": "drone"})
    assert default.status_code == 200, default.text
    origin, destination = point_by_id(reference, "base"), point_by_id(reference, "pad-north")
    assert origin is not None and destination is not None
    server_default = plans_service.default_scenario(
        reference, origin, destination, resolve.air_route_for(reference, origin, destination)
    )
    assert server_default.drone_route == "detour"
    same = api.post("/api/requests/101/return-candidates", json={
        "mode": "drone", "start_at": None, "scenario": server_default.model_dump(mode="json"),
    })
    assert default.json()["items"] == same.json()["items"]
    car = api.get("/api/requests/101/return-candidates", params={
        "mode": "car", "drone_id": "drone-30", "start_at": "2026-12-05T09:10:00+09:00", "weather_preset": "cautious",
    }).json()
    assert (car["mode"], car["vehicle_id"], car["start_at"]) == ("car", "pickup-4x4", iso(9, 10))
    assert [c["request"]["id"] for c in car["items"]] == [102]
    err = assert_error(api.get("/api/requests/101/return-candidates", params={"mode": "drone", "drone_id": "nope"}), 422,
                       "validation_error")
    assert err["fields"][0]["path"] == "drone_id"
    assert_error(api.get("/api/requests/999/return-candidates", params={"mode": "drone"}), 404, "not_found")


def test_ready_09_20_no_wait(api: TestClient, reference: Reference) -> None:
    """Приёмка 4: готовность № 102 09:20 → ожидания нет, погрузка с 09:30."""
    patch(api, 102, ready_at=iso(9, 20))
    p = preview(api, selection(reference, ret={"kind": "request", "id": 102, "version": 2}))
    w = p["variants"]["with_return"]["summary"]
    assert w["return_wait_s"] == 0 and w["return_wait_from_at"] is None
    assert w["site_departure_at"] == iso(9, 33)
    [c] = p["candidates"]
    assert c["wait_s"] == 0 and c["pickup_at"] == iso(9, 30) and c["verdict"] == "on_time"


def test_deadline_10_00_late_needs_acceptance(api: TestClient, reference: Reference) -> None:
    """Приёмка 5: срок № 102 10:00 → опоздание 180 с; подтверждение только с согласием."""
    patch(api, 102, deadline_at=iso(10, 0))
    sel = selection(reference, ret={"kind": "request", "id": 102, "version": 2})
    p = preview(api, sel)
    [c] = p["candidates"]
    assert c["verdict"] == "late" and c["late_s"] == pytest.approx(180, abs=SEC)
    assert "3 мин" in c["reasons"][0]["message"]
    conf = p["confirm"]
    assert conf["allowed"] and conf["requires_lateness_acceptance"]
    assert [(x["direction"], x["request_id"]) for x in conf["lateness"]] == [("return", 102)]
    assert conf["lateness"][0]["late_s"] == pytest.approx(180, abs=SEC)

    err = assert_error(api.post("/api/plans", json=confirm_body(p)), 409, "lateness_not_accepted")
    assert err["fields"][0]["path"] == "accept_lateness" and "№ 102" in err["message"] and "3 мин" in err["message"]
    assert req(api, 101)["state"] == "open" and req(api, 102)["state"] == "open"
    plan = confirm(api, confirm_body(p, key="late-key-2", accept_lateness=True))
    assert plan["lateness_accepted"] is True and plan["preview"]["confirm"]["requires_lateness_acceptance"]


def test_indivisible_8kg_restricted_empty_available(api: TestClient, reference: Reference) -> None:
    """Приёмка 6: обратные 8 кг одним неделимым местом → кандидат недоступен с причиной, порожний доступен."""
    patch(api, 102, cargo={"name": "Керн", "kind": "sample", "units": 1, "weight_kg": 8, "divisible": False})
    cands = api.get("/api/requests/101/return-candidates", params={"mode": "drone"}).json()
    [c] = cands["items"]
    assert c["verdict"] == "restricted" and c["pickup_at"] is None and c["cost_diff_rub"] is None
    reason = c["reasons"][0]
    assert reason["code"] == "unit_overweight_return" and "8 кг" in reason["message"] and "5 кг" in reason["message"]

    p = preview(api, selection(reference, ret={"kind": "request", "id": 102, "version": 2}))
    assert p["variants"]["with_return"]["summary"] is None and p["comparison"] is None
    assert not p["confirm"]["allowed"] and p["confirm"]["blockers"][0]["code"] == "unit_overweight_return"
    err = assert_error(api.post("/api/plans", json=confirm_body(p)), 409, "plan_not_confirmable")
    assert "8 кг" in err["message"]
    empty = preview(api, selection(reference, ret={"kind": "empty"}))
    assert empty["confirm"]["allowed"] and empty["variants"]["empty"]["summary"] is not None


def _three_places_forward(api: TestClient) -> int:
    resp = api.post("/api/requests", json=new_request(
        destination_id="pad-north", cargo={"name": "Комплект датчиков", "kind": "part", "units": 3, "weight_kg": 9,
                                           "divisible": True},
        ready_at=iso(9, 0), deadline_at=iso(12, 0), priority="emergency", reason="Замена датчиков",
    ))
    assert resp.status_code == 201, resp.text
    return int(resp.json()["id"])


def test_three_places_three_cycles_and_unknown_base_charging(api: TestClient, reference: Reference) -> None:
    """Приёмка 7 и 8: три места по 3 кг и готовая проба → три цикла, проба в первом; зарядка на базе
    «неизвестно» → «Недостаточно данных», подтверждение закрыто с причиной."""
    patch(api, 102, ready_at=iso(9, 0))
    fid = _three_places_forward(api)
    sel = selection(reference, forward=(fid, 1), ret={"kind": "request", "id": 102, "version": 2})
    p = preview(api, sel)
    assert p["variants"]["with_return"]["summary"]["cycles_count"] == 3
    cycles = p["variants"]["with_return"]["result"]["vehicles"]["drone"]["cycles"]
    assert [c["forward_units"] for c in cycles] == [1, 1, 1]
    assert [c["return_units"] for c in cycles] == [1, 0, 0]
    assert p["confirm"]["allowed"]

    sel["scenario"]["infrastructure"]["charging_base"] = "unknown"
    blocked = preview(api, sel)
    assert blocked["variants"]["with_return"]["result"]["vehicles"]["drone"]["status"] == "insufficient_data"
    assert blocked["variants"]["with_return"]["summary"] is None
    assert not blocked["confirm"]["allowed"]
    [blocker] = blocked["confirm"]["blockers"]
    assert blocker["code"] == "base_charging_unknown" and "3 цикла" in blocker["message"]
    err = assert_error(api.post("/api/plans", json=confirm_body(blocked)), 409, "plan_not_confirmable")
    assert "зарядка на базе" in err["message"]
    assert req(api, fid)["state"] == "open"


def test_unknown_tariff_null_diff_not_blocking(api: TestClient, reference: Reference) -> None:
    sel = selection(reference)
    sel["scenario"]["vehicle_overrides"]["drone"] = {
        "speed_kmh": None, "tariffs": {"fixed_rub": 0, "per_km_rub": 0, "per_hour_rub": None},
    }
    p = preview(api, sel)
    assert p["variants"]["empty"]["summary"]["cost_total_rub"] is None
    assert p["variants"]["with_return"]["summary"]["cost_total_rub"] is None
    assert p["comparison"]["cost_diff_rub"] is None
    assert p["comparison"]["occupancy_diff_s"] == pytest.approx(780, abs=SEC)
    assert p["candidates"][0]["cost_diff_rub"] is None
    assert p["confirm"]["allowed"]
    plan = confirm(api, confirm_body(p))
    assert plan["cost_total_rub"] is None and plan["vehicle_free_at"] == iso(10, 5)


def test_other_point_and_taken_requests_are_not_candidates(api: TestClient, reference: Reference) -> None:
    """Приёмка 9: заявка «Северная → Восточная» и обратная заявка, занятая другим планом, — не кандидаты."""
    other = api.post("/api/requests", json=new_request(origin_id="pad-north", destination_id="pad-east")).json()
    taken = api.post("/api/requests", json=new_request(origin_id="pad-north", destination_id="base")).json()
    forward2 = api.post("/api/requests", json=new_request(destination_id="pad-north")).json()
    before = api.get("/api/requests/101/return-candidates", params={"mode": "drone"}).json()
    assert sorted(c["request"]["id"] for c in before["items"]) == sorted([102, taken["id"]])
    assert other["id"] not in [c["request"]["id"] for c in before["items"]]

    p = preview(api, selection(reference, forward=(forward2["id"], 1), ret={"kind": "request", "id": taken["id"], "version": 1}))
    confirm(api, confirm_body(p))
    after = api.get("/api/requests/101/return-candidates", params={"mode": "drone"}).json()
    assert [c["request"]["id"] for c in after["items"]] == [102]
    err = assert_error(
        api.post("/api/plans/preview", json=selection(reference, ret={"kind": "request", "id": taken["id"], "version": 2})),
        409, "request_unavailable",
    )
    assert err["fields"][0]["path"] == "return_choice" and "другому плану" in err["message"]


def test_plan_from_site_is_blocked_d21(api: TestClient, reference: Reference) -> None:
    cands = api.get("/api/requests/102/return-candidates", params={"mode": "drone"}).json()
    assert [b["code"] for b in cands["plan_blockers"]] == ["plan_origin_not_base"] and cands["items"] == []
    sel = selection(reference, forward=(102, 1), ret={"kind": "empty"})
    sel["scenario"] = scenario(reference, "pad-north", "base")
    p = preview(api, sel)
    assert not p["confirm"]["allowed"] and p["candidates"] == []
    assert p["confirm"]["blockers"][0]["code"] == "plan_origin_not_base"
    assert_error(api.post("/api/plans", json=confirm_body(p)), 409, "plan_not_confirmable")


# ---------------------------------------------------------------------------
# Подтверждение
# ---------------------------------------------------------------------------


def test_confirm_read_list_and_queue(api: TestClient, reference: Reference) -> None:
    p = preview(api, selection(reference))
    plan = confirm(api, confirm_body(p))
    assert (plan["id"], plan["status"], plan["mode"], plan["vehicle_id"], plan["chosen"]) == (
        1, "confirmed", "drone", "drone-5", "with_return"
    )
    assert plan["start_at"] == iso(9, 0) and plan["vehicle_free_at"] == iso(10, 5)
    assert plan["cost_total_rub"] == pytest.approx(6_500, abs=RUB)
    assert (plan["forward"]["id"], plan["forward"]["state"], plan["forward"]["plan_id"]) == (101, "assigned", 1)
    assert (plan["return_request"]["id"], plan["return_request"]["plan_direction"]) == (102, "return")
    assert plan["simulation"] is None and plan["cancelled_at"] is None and plan["lateness_accepted"] is False
    assert plan["created_at"].endswith("+09:00")
    # снимок — предпросмотр на момент подтверждения (заявки ещё открыты)
    assert plan["preview"]["fingerprint"] == p["fingerprint"]
    assert plan["preview"]["variants"]["with_return"]["summary"] == p["variants"]["with_return"]["summary"]
    assert plan["preview"]["forward"]["state"] == "open"

    assert api.get("/api/plans/1").json() == plan
    listed = api.get("/api/plans").json()
    assert [PlanSummary.model_validate(x).id for x in listed] == [1]
    assert "preview" not in listed[0]
    assert api.get("/api/plans", params={"status": "cancelled"}).json() == []
    assert len(api.get("/api/plans", params=[("status", "confirmed"), ("status", "in_progress")]).json()) == 1
    assert_error(api.get("/api/plans/7"), 404, "not_found")

    q = api.get("/api/requests", params={"state": ["open", "assigned"]}).json()["items"]
    assert [(r["id"], r["state"], r["plan_id"]) for r in q] == [
        (104, "open", None), (103, "open", None), (101, "assigned", 1), (102, "assigned", 1)
    ]
    assert (req(api, 101)["version"], req(api, 102)["version"]) == (2, 2)
    # назначенную заявку изменить нельзя — с номером плана
    err = assert_error(api.patch("/api/requests/102", json={"expected_version": 2, "priority": "routine"}), 409,
                       "request_unavailable")
    assert "план № 1" in err["message"]


def test_idempotency(api: TestClient, reference: Reference) -> None:
    p = preview(api, selection(reference))
    body = confirm_body(p, key="same-key-123")
    first = confirm(api, body, 201)
    again = confirm(api, body, 200)
    assert again["id"] == first["id"] and len(api.get("/api/plans").json()) == 1
    err = assert_error(api.post("/api/plans", json=body | {"accept_lateness": True}), 409, "idempotency_conflict")
    assert err["fields"][0]["path"] == "idempotency_key" and "№ 1" in err["message"]


def test_confirm_conflicts(api: TestClient, reference: Reference) -> None:
    p = preview(api, selection(reference))
    err = assert_error(api.post("/api/plans", json=confirm_body(p, fingerprint="0" * 64)), 409, "stale_preview")
    assert err["message"] == "Данные изменились, пересчитайте план"
    # заявка изменилась после предпросмотра: старая версия → version_conflict
    patch(api, 102, priority="routine", reason=None)
    err = assert_error(api.post("/api/plans", json=confirm_body(p)), 409, "version_conflict")
    assert err["fields"][0]["path"] == "return_choice.version"
    # тот же выбор с новой версией, но старый отпечаток (готовность не менялась — числа те же, версия другая)
    sel = selection(reference, ret={"kind": "request", "id": 102, "version": 2})
    stale = confirm_body(p) | {"return_choice": sel["return_choice"]}
    assert_error(api.post("/api/plans", json=stale), 409, "stale_preview")
    assert api.get("/api/plans").json() == []
    assert (req(api, 101)["state"], req(api, 101)["version"]) == ("open", 1)


def test_concurrent_confirmations_one_wins(
    api: TestClient, reference: Reference, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Приёмка 11: два подтверждения из двух потоков, разные прямые заявки и одна обратная → один план."""
    other = api.post("/api/requests", json=new_request(destination_id="pad-north")).json()
    p1 = preview(api, selection(reference))
    p2 = preview(api, selection(reference, forward=(other["id"], 1)))
    bodies = [confirm_body(p1, key="thread-key-1"), confirm_body(p2, key="thread-key-2")]
    barrier = threading.Barrier(2)
    # Оба потока сначала проходят чтение и получение маршрутов (обе видят № 102 открытой) и только потом
    # одновременно входят в транзакцию записи.
    inside = threading.Barrier(2, timeout=10)
    routes = plans_service._routes

    def routes_then_wait(*args: Any, **kwargs: Any) -> Any:
        result = routes(*args, **kwargs)
        inside.wait()
        return result

    monkeypatch.setattr(plans_service, "_routes", routes_then_wait)
    results: list[Any] = [None, None]

    def run(i: int) -> None:
        barrier.wait()
        results[i] = api.post("/api/plans", json=bodies[i])

    threads = [threading.Thread(target=run, args=(i,)) for i in range(2)]
    for th in threads:
        th.start()
    for th in threads:
        th.join(timeout=30)
    codes = sorted(r.status_code for r in results)
    assert codes == [201, 409], [r.text for r in results]
    winner = next(i for i in range(2) if results[i].status_code == 201)
    loser = 1 - winner
    err = assert_error(results[loser], 409, "request_unavailable")
    assert err["fields"][0]["path"] == "return_choice"
    assert "№ 102 уже назначена другому плану" in err["message"] and "Обновите список кандидатов" in err["message"]
    plans = api.get("/api/plans").json()
    assert len(plans) == 1 and plans[0]["return_request"]["id"] == 102
    loser_forward = bodies[loser]["forward"]["id"]
    assert (req(api, loser_forward)["state"], req(api, loser_forward)["version"]) == ("open", 1)
    assert req(api, 102)["plan_id"] == plans[0]["id"]


def test_reservation_guards(api: TestClient, reference: Reference, cache_settings: Settings) -> None:
    """D20: условное резервирование и уникальный индекс активных связей — защита, даже если проверки обойдены."""
    with connection(cache_settings.db_path) as conn:
        stale = requests_repo.get(conn, 102)
    assert stale is not None and stale.state == "open"
    confirm(api, confirm_body(preview(api, selection(reference))))
    # снимок заявки до чужого подтверждения: условное обновление по версии и состоянию не проходит
    with plans_repo.immediate(cache_settings.db_path) as conn:
        with pytest.raises(ApiError) as exc:
            plans_service._reserve(conn, stale, "return_choice", SCENARIO_CLOCK)
    assert exc.value.code == "request_unavailable" and exc.value.fields[0].path == "return_choice"
    # вторая активная связь с той же заявкой отклоняется индексом; транзакция откатывается целиком
    with pytest.raises(sqlite3.IntegrityError):
        with plans_repo.immediate(cache_settings.db_path) as conn:
            cur = conn.execute(
                "INSERT INTO plans (status, mode, vehicle_id, start_at, chosen) "
                "VALUES ('confirmed', 'drone', 'drone-5', ?, 'empty')", (SCENARIO_CLOCK.isoformat(),)
            )
            assert cur.lastrowid is not None
            plans_repo.insert_link(conn, int(cur.lastrowid), 102, "return")
    assert len(api.get("/api/plans").json()) == 1


def test_manual_return_creates_linked_request(api: TestClient, reference: Reference) -> None:
    p = preview(api, selection(reference, ret=manual_return()))
    assert p["return_request"] is None
    w = p["variants"]["with_return"]["summary"]
    assert w["return_wait_s"] == 0 and w["return_delivered_at"] is not None
    plan = confirm(api, confirm_body(p))
    ret = plan["return_request"]
    assert ret is not None and ret["id"] == 105
    assert (ret["origin_id"], ret["destination_id"], ret["linked_forward_request_id"]) == ("pad-north", "base", 101)
    assert (ret["state"], ret["plan_id"], ret["plan_direction"], ret["version"]) == ("assigned", plan["id"], "return", 1)
    assert ret["provenance"]["kind"] == "user_input" and ret["created_at"] == iso(9, 0)
    assert plan["preview"]["return_request"] is None
    # отмена: ручная обратная заявка остаётся в очереди как обычная открытая
    cancelled = api.post(f"/api/plans/{plan['id']}/cancel").json()
    assert cancelled["status"] == "cancelled"
    assert (req(api, 105)["state"], req(api, 105)["plan_id"]) == ("open", None)
    assert 105 in [r["id"] for r in api.get("/api/requests").json()["items"]]


def test_failure_after_manual_insert_rolls_back_everything(
    cache_settings: Settings, reference: Reference, monkeypatch: pytest.MonkeyPatch
) -> None:
    with TestClient(create_app(cache_settings), raise_server_exceptions=False) as api:
        p = preview(api, selection(reference, ret=manual_return()))

        def boom(*_: Any, **__: Any) -> int:
            raise RuntimeError("искусственный сбой после вставки ручной заявки")

        monkeypatch.setattr(plans_repo, "insert_plan", boom)
        resp = api.post("/api/plans", json=confirm_body(p))
        assert_error(resp, 500, "internal")
        monkeypatch.undo()
        assert_error(api.get("/api/requests/105"), 404, "not_found")
        assert (req(api, 101)["state"], req(api, 101)["version"]) == ("open", 1)
        assert api.get("/api/plans").json() == []
        # после сбоя тот же ключ подтверждает план нормально
        plan = confirm(api, confirm_body(p))
        assert plan["return_request"]["id"] == 105


# ---------------------------------------------------------------------------
# Отмена
# ---------------------------------------------------------------------------


def test_cancel_returns_requests_and_rejects_repeats(api: TestClient, reference: Reference, cache_settings: Settings) -> None:
    plan = confirm(api, confirm_body(preview(api, selection(reference))))
    resp = api.post(f"/api/plans/{plan['id']}/cancel")
    assert resp.status_code == 200, resp.text
    body = PlanDetail.model_validate(resp.json())
    assert body.status == "cancelled" and body.cancelled_at is not None
    for rid in (101, 102):
        r = req(api, rid)
        assert (r["state"], r["version"], r["plan_id"]) == ("open", 3, None)
    assert body.forward.state == "open" and body.return_request is not None and body.return_request.id == 102
    err = assert_error(api.post(f"/api/plans/{plan['id']}/cancel"), 409, "conflict")
    assert "уже отменён" in err["message"]
    assert [x["id"] for x in api.get("/api/plans", params={"status": "cancelled"}).json()] == [plan["id"]]
    assert_error(api.post("/api/plans/99/cancel"), 404, "not_found")
    # те же заявки можно снова запланировать
    again = confirm(api, confirm_body(preview(api, selection(reference, forward=(101, 3),
                                                             ret={"kind": "request", "id": 102, "version": 3})),
                                      key="second-plan-key"))
    assert again["id"] == 2 and req(api, 102)["plan_id"] == 2

    # начатый план отменить нельзя
    with plans_repo.immediate(cache_settings.db_path) as conn:
        assert plans_repo.set_status(conn, 2, from_status="confirmed", to_status="in_progress", updated_at=SCENARIO_CLOCK)
    err = assert_error(api.post("/api/plans/2/cancel"), 409, "plan_already_started")
    assert "План № 2" in err["message"]
    assert req(api, 101)["state"] == "assigned"
