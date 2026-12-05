"""Аналитика полётов (ARCHITECTURE §16): правила подсчёта, демо-архив, рейсы планов, API.

Часы сценария 09:00+09:00 заданы явно; маршруты — из снимка (``ROUTING_MODE=cache_only``), без сети.
"""

from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import SCENARIO_TZ, Settings
from app.domain import analytics as an
from app.domain.models import (
    AnalyticsReport,
    FlightCargoRecord,
    FlightDetail,
    FlightEvent,
    FlightLink,
    FlightRecord,
)
from app.main import create_app
from app.services import analytics as analytics_service
from app.services import simulations as sims
from app.storage.db import connection
from tests.conftest import SCENARIO_CLOCK
from tests.test_plan_simulation import control_plan, create_sim, goto
from tests.test_simulation import T0, FakeClock

# ---------------------------------------------------------------------------
# Фабрика записей для правил подсчёта
# ---------------------------------------------------------------------------

C = SCENARIO_CLOCK


def at(minutes: float, day: int = 0) -> datetime:
    return C + timedelta(days=day, minutes=minutes)


def cargo(
    ref: str,
    *,
    direction: str = "forward",
    kind: str = "part",
    priority: str = "routine",
    order_units: int = 1,
    units: int = 1,
    delivered: int | None = None,
    delivered_at: datetime | None = None,
    deadline_at: datetime | None = None,
    weight_kg: float = 2.0,
) -> FlightCargoRecord:
    delivered = units if delivered is None else delivered
    return FlightCargoRecord(
        request_ref=ref, request_id=None, direction=direction, name=f"Груз {ref}", kind=kind, priority=priority,
        recipient_unit=None, order_units=order_units, order_weight_kg=weight_kg * order_units / units,
        deadline_at=deadline_at or at(600), causes_downtime=False, downtime_rate_rub_per_min=None,
        units_planned=units, weight_planned_kg=weight_kg, planned_delivery_at=None,
        units_delivered=delivered, delivered_at=delivered_at if delivered else None,
    )


def record(
    rid: str,
    departure: datetime,
    items: list[FlightCargoRecord],
    *,
    ended: bool = True,
    ended_early: bool = False,
) -> FlightRecord:
    return FlightRecord(
        id=rid, code=rid, source="synthetic_archive", plan_id=None, vehicle_id="drone-30", departure_at=departure,
        origin_id="base", destination_id="pad-north", cargo=items, planned_end_at=None,
        ended_at=departure + timedelta(minutes=50) if ended else None, ended_early=ended_early,
        end_note="Рейс прерван: ветер" if ended_early else None, simulation_status=None,
        link=FlightLink(state="online", lost_count=0, last_position=None, last_update_at=None), events=[],
        route_geometry=None, car_comparison=None, stored_outcome=None,
    )


def period_report(records: list[FlightRecord], days: int = 30) -> tuple[Any, list[FlightRecord]]:
    from_at, to_at = an.period_bounds(C, days)
    past = [r for r in records if r.departure_at <= to_at]
    period = [r for r in past if an.in_period(r, from_at, to_at)]
    orders = an.orders_from(past)
    return an.summary(period, orders), period


# ---------------------------------------------------------------------------
# Правила (domain)
# ---------------------------------------------------------------------------


def test_flight_with_two_delivered_requests_is_one_flight_and_two_orders() -> None:
    r = record("f1", at(-120), [
        cargo("№ 1", delivered_at=at(-95)),
        cargo("№ 2", direction="return", kind="sample", delivered_at=at(-75)),
    ])
    s, _ = period_report([r])
    assert (s.flights_sent, s.orders_delivered) == (1, 2)
    assert (s.returns_finished, s.returns_with_cargo, s.returns_with_cargo_share) == (1, 1, 1.0)
    chart = {c.category: c.orders_count for c in an.cargo_chart(an.orders_from([r]), {"f1"})}
    assert chart == {"emergency_part": 0, "planned_part": 1, "consumable": 0, "sample": 1, "other": 0}


def test_order_split_across_flights_is_counted_once() -> None:
    first = record("f1", at(0, day=-3), [cargo("№ 7", order_units=4, units=2, delivered_at=at(20, day=-3))])
    second = record("f2", at(0, day=-1), [cargo("№ 7", order_units=4, units=2, delivered_at=at(20, day=-1))])
    s, _ = period_report([first, second])
    assert (s.flights_sent, s.orders_delivered) == (2, 1)
    orders = an.orders_from([first, second])
    assert orders["№ 7"].completing_flight_id == "f2"
    assert orders["№ 7"].delivered_at == at(20, day=-1)
    # Масса — все переданные места рейсов периода, а не заказ дважды.
    assert s.delivered_weight_kg == pytest.approx(4.0)
    # Первая часть ещё не делает заказ доставленным.
    only_first, _ = period_report([first])
    assert only_first.orders_delivered == 0


def test_order_completed_in_period_counts_even_if_first_part_was_earlier() -> None:
    old = record("old", at(0, day=-34), [cargo("№ 8", order_units=2, units=1, delivered_at=at(20, day=-34))])
    new = record("new", at(0, day=-2), [cargo("№ 8", order_units=2, units=1, delivered_at=at(20, day=-2))])
    s, period = period_report([old, new])
    assert [r.id for r in period] == ["new"]
    assert (s.flights_sent, s.orders_delivered) == (1, 1)


def test_unfinished_flight_is_not_in_success_denominator() -> None:
    ok = record("ok", at(-200), [cargo("№ 1", delivered_at=at(-180))])
    flying = record("fly", at(-20), [cargo("№ 2", delivered=0)], ended=False)
    s, _ = period_report([ok, flying])
    assert (s.flights_sent, s.flights_finished, s.flights_in_flight) == (2, 1, 1)
    assert s.flights_delivered_share == 1.0
    assert an.flight_outcome(flying)[0] == "in_flight"


def test_outcomes_success_late_failed() -> None:
    late = record("late", at(-100), [cargo("№ 1", delivered_at=at(-50), deadline_at=at(-60))])
    aborted = record("ab", at(-100), [cargo("№ 2", delivered=0)], ended_early=True)
    missing = record("miss", at(-100), [
        cargo("№ 3", delivered_at=at(-80)),
        cargo("№ 4", direction="return", kind="sample", delivered=0),
    ])
    assert an.flight_outcome(late)[0] == "late"
    assert an.flight_outcome(aborted)[0] == "failed"
    assert an.flight_outcome(missing)[0] == "failed"
    s, _ = period_report([late, aborted, missing])
    # «Успешные» в карточке — доставившие груз (успешный + с опозданием).
    assert (s.flights_success, s.flights_late, s.flights_failed, s.flights_delivered) == (0, 1, 2, 1)
    assert s.flights_delivered_share == pytest.approx(1 / 3)
    # Заказы: № 1 (с опозданием) и № 3 (в срок) доставлены.
    assert (s.orders_delivered, s.orders_on_time) == (2, 1)
    assert s.orders_on_time_share == pytest.approx(0.5)


def test_zero_denominators_give_no_share() -> None:
    s, _ = period_report([])
    assert s.flights_sent == 0
    assert s.flights_delivered_share is None and s.orders_on_time_share is None and s.returns_with_cargo_share is None


def test_categories() -> None:
    assert an.category_of("part", "emergency") == "emergency_part"
    assert an.category_of("part", "urgent") == "planned_part"
    assert an.category_of("consumable", "emergency") == "consumable"
    assert an.category_of("sample", "routine") == "sample"
    assert an.category_of("other", "routine") == "other"


# ---------------------------------------------------------------------------
# Демо-архив и API
# ---------------------------------------------------------------------------


@pytest.fixture
def settings_cache(tmp_path: Path) -> Settings:
    return Settings(db_path=tmp_path / "analytics.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def api(settings_cache: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings_cache)) as c:
        yield c


def get_report(client: TestClient, **params: str) -> dict[str, Any]:
    resp = client.get("/api/analytics", params=params)
    assert resp.status_code == 200, resp.text
    AnalyticsReport.model_validate(resp.json())
    return resp.json()


def test_archive_seed_is_idempotent(settings_cache: Settings) -> None:
    for _ in range(2):
        with TestClient(create_app(settings_cache)):
            pass
    with connection(settings_cache.db_path) as conn:
        rows = conn.execute("SELECT seed_key, COUNT(*) AS n FROM flight_records GROUP BY seed_key").fetchall()
    assert len(rows) == len(analytics_service.load_archive_seeds())
    assert all(r["n"] == 1 for r in rows)


def test_archive_outcomes_match_seeds(api: TestClient) -> None:
    rows = {r["code"]: r for r in get_report(api)["flights"]}
    for seed in analytics_service.load_archive_seeds():
        if seed.code in rows:
            assert rows[seed.code]["outcome"] == seed.expected_outcome, seed.code
    outcomes = {r["outcome"] for r in rows.values()}
    assert outcomes == {"success", "late", "failed", "in_flight"}
    assert any(r["return_cargo"] and r["outcome"] == "success" for r in rows.values())
    assert all(r["source"] == "synthetic_archive" for r in rows.values())


def test_report_uses_one_period(api: TestClient) -> None:
    rep = get_report(api)
    period, s = rep["period"], rep["summary"]
    assert period["to_at"] == SCENARIO_CLOCK.isoformat() and period["days"] == 30
    assert period["clock"]["now_at"] == period["to_at"]
    from_at = datetime.fromisoformat(period["from_at"])
    to_at = datetime.fromisoformat(period["to_at"])
    flights = rep["flights"]
    assert all(from_at <= datetime.fromisoformat(f["departure_at"]) <= to_at for f in flights)
    assert period["kind"] == "last_days"
    assert sum(o["flights_count"] for o in rep["outcome_chart"]) == s["flights_sent"]
    assert s["flights_sent"] == len(flights)
    assert s["flights_in_flight"] == sum(1 for f in flights if f["outcome"] == "in_flight")
    assert sum(c["orders_count"] for c in rep["cargo_chart"]) == s["orders_delivered"]
    # Новые сверху.
    deps = [f["departure_at"] for f in flights]
    assert deps == sorted(deps, reverse=True)
    # А-01 отправлен 34 суток назад — вне периода, но его часть заказа № А-501 учтена при доставке рейсом А-02.
    codes = {f["code"] for f in flights}
    assert "А-01" not in codes and "А-02" in codes


def test_outcome_chart_matches_summary(api: TestClient) -> None:
    rep = get_report(api)
    chart = {o["outcome"]: o for o in rep["outcome_chart"]}
    s = rep["summary"]
    assert list(chart) == ["success", "late", "failed", "in_flight"]
    assert chart["success"]["flights_count"] == s["flights_success"]
    assert chart["late"]["flights_count"] == s["flights_late"]
    assert chart["failed"]["flights_count"] == s["flights_failed"]
    assert chart["in_flight"]["flights_count"] == s["flights_in_flight"]
    assert abs(sum(o["share"] for o in chart.values()) - 1) < 1e-9
    assert chart["success"]["label"] == "Успешный"


def test_report_for_dates(api: TestClient) -> None:
    to_day = C.date()
    from_day = to_day - timedelta(days=6)
    rep = get_report(api, **{"from": from_day.isoformat(), "to": to_day.isoformat()})
    period = rep["period"]
    assert period["kind"] == "dates" and period["days"] == 7
    assert period["from_date"] == from_day.isoformat() and period["to_date"] == to_day.isoformat()
    assert period["from_at"] == datetime.combine(from_day, datetime.min.time(), tzinfo=SCENARIO_TZ).isoformat()
    # Конец — не позже часов сценария.
    assert period["to_at"] == C.isoformat()
    from_at = datetime.fromisoformat(period["from_at"])
    flights = rep["flights"]
    assert flights and all(from_at <= datetime.fromisoformat(f["departure_at"]) <= C for f in flights)
    assert rep["summary"]["flights_sent"] == len(flights)
    assert sum(o["flights_count"] for o in rep["outcome_chart"]) == len(flights)
    # Все рейсы этих дат — подмножество 30-суточного отчёта.
    full = {f["id"] for f in get_report(api)["flights"]}
    assert {f["id"] for f in flights} <= full
    assert period["earliest_date"] is not None and period["earliest_date"] <= from_day.isoformat()


def test_report_for_dates_without_flights(api: TestClient) -> None:
    day = (C - timedelta(days=200)).date().isoformat()
    rep = get_report(api, **{"from": day, "to": day})
    s = rep["summary"]
    assert s["flights_sent"] == 0 and rep["flights"] == []
    assert s["flights_delivered_share"] is None and s["orders_on_time_share"] is None
    assert all(o["share"] is None and o["flights_count"] == 0 for o in rep["outcome_chart"])


def test_report_dates_future_end_is_cut_to_clock(api: TestClient) -> None:
    to_day = (C + timedelta(days=5)).date().isoformat()
    rep = get_report(api, **{"from": C.date().isoformat(), "to": to_day})
    assert rep["period"]["to_at"] == C.isoformat() and rep["period"]["to_date"] == C.date().isoformat()


@pytest.mark.parametrize(
    "params",
    [
        {"from": "2026-11-20"},
        {"from": "2026-11-20", "to": "2026-11-10"},
        {"from": "2099-01-01", "to": "2099-01-02"},
        {"from": "2020-01-01", "to": "2026-11-10"},
        {"from": "не дата", "to": "2026-11-10"},
    ],
)
def test_report_dates_rejected(api: TestClient, params: dict[str, str]) -> None:
    resp = api.get("/api/analytics", params=params)
    assert resp.status_code == 422, resp.text
    assert resp.json()["error"]["code"] == "validation_error"


def test_archive_split_and_retried_orders_counted_once(api: TestClient) -> None:
    rep = get_report(api)
    flights = rep["flights"]
    refs = [c["request_ref"] for f in flights for c in f["forward"] + f["return_cargo"]]
    # № А-506: первый рейс прерван, второй доставил — один заказ. № А-501: две партии — один заказ.
    assert refs.count("№ А-506") == 2
    delivered = an.orders_from([])  # пустая история — пусто
    assert delivered == {}
    # Заказы периода, переданные полностью: каждый ровно один раз в диаграмме.
    s = rep["summary"]
    distinct_delivered = {
        c["request_ref"] for f in flights for c in f["forward"] + f["return_cargo"]
        if c["outcome"] in ("delivered_on_time", "delivered_late")
    }
    assert s["orders_delivered"] == len(distinct_delivered)


def test_report_is_stable_across_reloads(api: TestClient) -> None:
    assert get_report(api) == get_report(api)


def test_link_loss_and_restore_in_archive_history(api: TestClient) -> None:
    resp = api.get("/api/analytics/flights/archive-03")
    assert resp.status_code == 200, resp.text
    d = FlightDetail.model_validate(resp.json())
    types = [e.type for e in d.events]
    assert "link_lost" in types and "link_restored" in types
    assert types.index("link_lost") < types.index("link_restored")
    lost = next(e for e in d.events if e.type == "link_lost")
    assert lost.position is not None
    assert any(e.late for e in d.events)
    assert d.link.state == "online" and d.link.lost_count == 1
    assert d.outcome == "success"  # потеря связи сама по себе итог не определяет
    assert len(d.forward) == 1 and len(d.return_cargo) == 1
    assert d.route_geometry is not None and d.source_label.startswith("Демо-архив")


def test_lost_link_in_flight_shows_last_known_position(api: TestClient) -> None:
    d = FlightDetail.model_validate(api.get("/api/analytics/flights/archive-13").json())
    assert d.outcome == "in_flight"
    assert d.link.state == "lost" and d.link.last_position is not None and d.link.last_update_at is not None
    # После потери связи события не получены: груз ещё в пути, фактического времени нет.
    assert d.forward[0].outcome == "in_transit" and d.delivered_at is None
    assert d.events[-1].type == "link_lost"


def test_emergency_effect_is_model_estimate(api: TestClient) -> None:
    eff = get_report(api)["effect"]
    assert eff["candidates_count"] >= 2 and eff["orders_count"] == eff["candidates_count"]
    assert eff["waiting_saved_s"] is not None and eff["total_saving_rub"] is not None
    assert "Модельная оценка" in eff["note"] and "бригады" in eff["note"]
    # Рейс с задержкой вылета — дрон доставил позже модельного автомобиля: экономия отрицательная, не скрыта.
    late = next(i for i in eff["items"] if i["request_ref"] == "№ А-505")
    assert late["waiting_saved_s"] < 0


def test_effect_without_car_route_explains_missing(tmp_path: Path) -> None:
    # Сервис маршрутов отключён: дорога неизвестна → автомобиль «недостаточно данных», эффекта нет.
    settings = Settings(db_path=tmp_path / "off.db", routing_mode="off", scenario_clock=SCENARIO_CLOCK)
    with TestClient(create_app(settings)) as client:
        eff = get_report(client)["effect"]
    assert eff["orders_count"] == 0 and eff["waiting_saved_s"] is None and eff["total_saving_rub"] is None
    assert any("автомобиль не проходит проверку модели" in m for m in eff["missing"])


def test_unknown_flight_is_404(api: TestClient) -> None:
    resp = api.get("/api/analytics/flights/nope")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_demo_reset_recreates_archive_without_duplicates(api: TestClient, settings_cache: Settings) -> None:
    before = get_report(api)
    assert api.post("/api/demo/reset").status_code == 200
    after = get_report(api)
    assert [f["id"] for f in after["flights"]] == [f["id"] for f in before["flights"]]
    with connection(settings_cache.db_path) as conn:
        n = conn.execute("SELECT COUNT(*) FROM flight_records").fetchone()[0]
    assert n == len(analytics_service.load_archive_seeds())


# ---------------------------------------------------------------------------
# Рейс подтверждённого плана
# ---------------------------------------------------------------------------


@pytest.fixture
def fake_clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    c = FakeClock()
    monkeypatch.setattr(sims, "utc_now", c)
    return c


@pytest.fixture
def plan_api(settings_cache: Settings, fake_clock: FakeClock) -> Iterator[TestClient]:
    with TestClient(create_app(settings_cache)) as c:
        yield c


def plan_row(client: TestClient, plan_id: int) -> dict[str, Any] | None:
    return next((f for f in get_report(client)["flights"] if f["id"] == f"plan-{plan_id}"), None)


def test_plan_flight_lifecycle(plan_api: TestClient, fake_clock: FakeClock, reference: Any) -> None:
    plan = control_plan(plan_api, reference)  # 101 туда, 102 обратно, старт 09:00 = часы сценария
    sim = create_sim(plan_api, plan["id"])
    # Подтверждён, но не отправлен — в аналитику не попадает.
    assert plan_row(plan_api, plan["id"]) is None

    fake_clock.now = T0
    assert plan_api.post(f"/api/simulations/{sim['id']}/start").status_code == 200
    goto(fake_clock, 10 * 60)
    row = plan_row(plan_api, plan["id"])
    assert row is not None and row["outcome"] == "in_flight" and row["source"] == "plan_simulation"
    before = get_report(plan_api)["summary"]

    # Связь теряется и восстанавливается — события в истории, итог не меняется.
    assert plan_api.post(f"/api/simulations/{sim['id']}/connection", json={"state": "lost"}).status_code == 200
    lost = FlightDetail.model_validate(plan_api.get(f"/api/analytics/flights/plan-{plan['id']}").json())
    assert lost.link.state == "lost" and lost.link.last_position is not None and lost.link.last_update_at is not None
    goto(fake_clock, 20 * 60)
    assert plan_api.post(f"/api/simulations/{sim['id']}/connection", json={"state": "online"}).status_code == 200

    goto(fake_clock, 4 * 3600)  # рейс завершён
    rep = get_report(plan_api)
    row = next(f for f in rep["flights"] if f["id"] == f"plan-{plan['id']}")
    assert row["outcome"] == "success"
    assert [c["request_ref"] for c in row["forward"]] == ["№ 101"]
    assert [c["request_ref"] for c in row["return_cargo"]] == ["№ 102"]
    assert row["delivered_at"] == "2026-12-05T09:30:00+09:00"  # контрольный сценарий §15.8
    s = rep["summary"]
    assert s["flights_sent"] == before["flights_sent"]
    assert s["flights_finished"] == before["flights_finished"] + 1
    assert s["orders_delivered"] == before["orders_delivered"] + 2  # один рейс — два заказа

    d = FlightDetail.model_validate(plan_api.get(f"/api/analytics/flights/plan-{plan['id']}").json())
    types = [e.type for e in d.events]
    assert "link_lost" in types and "link_restored" in types and types[-1] == "flight_completed"
    assert d.link.state == "online" and d.link.lost_count == 1
    assert d.forward[0].outcome == "delivered_on_time" and d.return_cargo[0].outcome == "delivered_on_time"
    # Аварийная заявка 101 — модельный эффект против автомобиля из снимка плана.
    assert [e.request_ref for e in d.effects] == ["№ 101"] and d.effects[0].included
    # Обновление страницы — тот же результат.
    assert get_report(plan_api) == rep


def test_flight_event_model_requires_offset() -> None:
    with pytest.raises(ValueError):
        naive = datetime(2026, 12, 5, 9, 0)  # noqa: DTZ001 — проверяем отказ без смещения
        FlightEvent(seq=1, at=naive, type="link_lost", message="x", late=False, position=None)
    ok = FlightEvent(seq=1, at=datetime(2026, 12, 5, 9, 0, tzinfo=SCENARIO_TZ), type="link_lost", message="x",
                     late=False, position=None)
    assert ok.at.utcoffset() == timedelta(hours=9)


def test_delivered_share_counts_weight_parts() -> None:
    """Делимый груз едет частями по весу: доставлены все части — весь груз, иначе доля вниз."""
    from app.domain.flight_records import delivered_share

    assert delivered_share(1, 3, 3) == 1
    assert delivered_share(1, 2, 3) == 0
    assert delivered_share(4, 1, 2) == 2
    assert delivered_share(2, 0, 1) == 0
    assert delivered_share(2, 1, 0) == 0
