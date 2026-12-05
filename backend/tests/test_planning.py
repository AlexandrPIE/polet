"""План рейса, чистые функции (ARCHITECTURE §15.4–15.6, §15.8; дополнение §3, §5, §6).

Заявки собираются в памяти; вход ядра — та же ``resolve.build_resolved``, что у сервиса; воздушный маршрут
настоящий, дорожный — из фабрики (без сети). Часы 09:00+09:00.
"""

from datetime import datetime, timedelta
from typing import Any

import pytest

from app.data.reference import point_by_id
from app.domain import planning
from app.domain.models import (
    CalculationResult,
    LegCargo,
    ManualReturn,
    PlanSelection,
    PlanVariant,
    Provenance,
    Reference,
    Request,
    RequestCargo,
    ResolvedParams,
    ScenarioParams,
    Tariffs,
    VehicleOverride,
    VehicleOverrides,
)
from app.domain.queue import to_row
from app.services import resolve
from app.services.plans import default_scenario
from tests.conftest import SCENARIO_CLOCK
from tests.engine_factories import road_route

START = SCENARIO_CLOCK
SEC = 0.1
RUB = 0.01
SYNTHETIC = Provenance(kind="synthetic", source_id="polet-model")


def t(hh: int, mm: int) -> datetime:
    return START.replace(hour=hh, minute=mm)


def iso(hh: int, mm: int) -> str:
    return t(hh, mm).isoformat()


def request(rid: int, origin: str, destination: str, **over: Any) -> Request:
    data: dict[str, Any] = {
        "id": rid, "version": 1, "origin_id": origin, "destination_id": destination, "recipient_unit": None,
        "cargo": RequestCargo(name="Груз", kind="other", units=1, weight_kg=1, divisible=False),
        "created_at": t(8, 40), "ready_at": t(9, 0), "deadline_at": t(12, 0), "priority": "routine", "reason": None,
        "causes_downtime": False, "downtime_rate_rub_per_min": None, "state": "open", "plan_id": None,
        "plan_direction": None, "linked_forward_request_id": None, "source_order_id": None,
        "provenance": SYNTHETIC, "updated_at": t(8, 40),
    }
    return Request.model_validate(data | over)


def r101(**over: Any) -> Request:
    data: dict[str, Any] = {
        "cargo": RequestCargo(name="Датчик давления", kind="part", units=1, weight_kg=4, divisible=False),
        "ready_at": t(9, 0), "deadline_at": t(9, 45), "priority": "emergency", "reason": "Остановлен насос",
        "causes_downtime": True, "downtime_rate_rub_per_min": 10_000,
    }
    return request(101, "base", "pad-north", **(data | over))


def r102(**over: Any) -> Request:
    data: dict[str, Any] = {
        "cargo": RequestCargo(name="Пробы нефти", kind="sample", units=1, weight_kg=2, divisible=False),
        "created_at": t(8, 45), "ready_at": t(9, 40), "deadline_at": t(10, 15), "priority": "urgent",
        "reason": "Приёмка лаборатории до 10:15", "recipient_unit": "Лаборатория",
    }
    return request(102, "pad-north", "base", **(data | over))


def r104() -> Request:
    return request(104, "pad-south", "base", cargo=RequestCargo(name="Пробы воды", kind="sample", units=1,
                                                                 weight_kg=1, divisible=False), deadline_at=t(11, 0))


def scenario(reference: Reference, forward: Request | None = None, **infra: Any) -> ScenarioParams:
    f = forward or r101()
    origin = point_by_id(reference, f.origin_id)
    destination = point_by_id(reference, f.destination_id)
    assert origin is not None and destination is not None
    # Контрольный сценарий §15.8 посчитан по прямой линии: обход зон без связи (умолчание) убран.
    air = resolve.air_route_for(reference, origin, destination).model_copy(update={"detour": None})
    sc = default_scenario(reference, origin, destination, air)
    if infra:
        sc = sc.model_copy(update={"infrastructure": sc.infrastructure.model_copy(update=infra)})
    return sc


def maker(reference: Reference, forward: Request, sc: ScenarioParams | None = None) -> planning.MakeResolved:
    """Вход ядра плана §15.4 — так же, как в сервисе."""
    origin = point_by_id(reference, forward.origin_id)
    destination = point_by_id(reference, forward.destination_id)
    assert origin is not None and destination is not None
    air = resolve.air_route_for(reference, origin, destination)
    road = road_route(forward.origin_id, forward.destination_id)
    fwd_leg = planning.leg_from_request(forward, START)

    def make(ret: LegCargo | None) -> ResolvedParams:
        return resolve.build_resolved(
            reference, origin=origin, destination=destination, scenario=sc or scenario(reference, forward),
            forward=fwd_leg, return_cargo=ret, downtime_applies=forward.causes_downtime,
            downtime_rate_rub_per_min=forward.downtime_rate_rub_per_min, air_route=air, road_route=road,
            forward_provenance=forward.provenance,
        )

    return make


def variants(
    reference: Reference, forward: Request, ret: Request | None, sc: ScenarioParams | None = None
) -> tuple[PlanVariant, PlanVariant | None]:
    leg = planning.leg_from_request(ret, START) if ret is not None else None
    empty, with_return = planning.compute_variants(maker(reference, forward, sc), leg)
    return (
        planning.make_variant("empty", empty, "drone", START),
        planning.make_variant("with_return", with_return, "drone", START) if with_return is not None else None,
    )


def candidate(reference: Reference, ret: Request, forward: Request | None = None, sc: ScenarioParams | None = None):  # type: ignore[no-untyped-def]
    f = forward or r101()
    empty, with_return = planning.compute_variants(maker(reference, f, sc), planning.leg_from_request(ret, START))
    assert with_return is not None
    return planning.make_candidate(to_row(ret, START), empty, with_return, "drone", START)


# ---------------------------------------------------------------------------
# Заявки → грузы плеч
# ---------------------------------------------------------------------------


def test_leg_from_request_relative_to_start() -> None:
    leg = planning.leg_from_request(r101(), START)
    assert (leg.request_id, leg.units, leg.weight_kg, leg.divisible) == (101, 1, 4, False)
    assert (leg.ready_s, leg.deadline_s) == (0, 2_700)
    later = planning.leg_from_request(r101(), t(10, 0))
    assert later.ready_s == 0  # готовность в прошлом — max(0, …)
    assert later.deadline_s == -900  # срок истёк до старта — отрицательный
    assert planning.leg_from_request(r102(), START).ready_s == 2_400


def test_leg_from_manual() -> None:
    manual = ManualReturn(
        cargo=RequestCargo(name="Керн", kind="sample", units=2, weight_kg=3, divisible=True),
        ready_at=t(9, 20), deadline_at=t(11, 0), priority="routine", causes_downtime=False,
        downtime_rate_rub_per_min=None,
    )
    leg = planning.leg_from_manual(manual, START)
    assert (leg.request_id, leg.units, leg.ready_s, leg.deadline_s) == (None, 2, 1_200, 7_200)


def test_absolute_moments_are_rounded_to_seconds() -> None:
    assert planning.at(START, 1_800.0000082).isoformat() == "2026-12-05T09:30:00+09:00"
    assert planning.at(START, 1_799.6).isoformat() == "2026-12-05T09:30:00+09:00"


# ---------------------------------------------------------------------------
# Кандидаты: только Б → А, только открытые, порядок групп
# ---------------------------------------------------------------------------


def test_return_candidate_matching() -> None:
    f = r101()
    assert planning.is_return_candidate(f, r102())
    assert not planning.is_return_candidate(f, r104())  # другая площадка
    assert not planning.is_return_candidate(f, request(105, "pad-north", "pad-east"))  # отдельная точка В
    assert not planning.is_return_candidate(f, request(106, "base", "pad-north"))  # то же направление
    assert not planning.is_return_candidate(f, r102(state="assigned", plan_id=7))  # занята другим планом
    assert not planning.is_return_candidate(f, r102(state="cancelled"))
    assert not planning.is_return_candidate(f, f)


def test_candidates_order_groups_then_queue(reference: Reference) -> None:
    on_time_routine = candidate(reference, r102(id=110, priority="routine", reason=None))
    on_time_urgent = candidate(reference, r102())
    late = candidate(reference, r102(id=111, deadline_at=t(10, 0)))
    restricted = candidate(reference, r102(id=112, cargo=RequestCargo(name="Керн", kind="sample", units=1,
                                                                        weight_kg=8, divisible=False)))
    assert [c.verdict for c in (on_time_routine, on_time_urgent, late, restricted)] == [
        "on_time", "on_time", "late", "restricted"
    ]
    ordered = planning.order_candidates([restricted, late, on_time_routine, on_time_urgent])
    assert [c.request.id for c in ordered] == [102, 110, 111, 112]


def test_plan_blockers_d21(reference: Reference) -> None:
    base, north = point_by_id(reference, "base"), point_by_id(reference, "pad-north")
    assert base is not None and north is not None
    assert planning.plan_blockers(base) == []
    [blocker] = planning.plan_blockers(north)
    assert (blocker.code, blocker.severity) == ("plan_origin_not_base", "fail")
    assert "обратным грузом" in blocker.message


# ---------------------------------------------------------------------------
# Контрольный сценарий §15.8 в абсолютном времени
# ---------------------------------------------------------------------------


def test_control_scenario_both_variants(reference: Reference) -> None:
    empty, with_return = variants(reference, r101(), r102())
    assert with_return is not None
    e, w = empty.summary, with_return.summary
    assert e is not None and w is not None
    assert empty.result.vehicles.drone.vehicle_id == "drone-5"

    assert e.cycles_count == w.cycles_count == 1
    assert e.forward_delivered_at.isoformat() == w.forward_delivered_at.isoformat() == iso(9, 30)
    assert e.forward_late_s == w.forward_late_s == 0
    # порожний: отправление 09:30, свободен 09:52, 5 200 ₽; пробы остаются на площадке
    assert (e.return_wait_s, e.return_wait_from_at, e.return_wait_to_at) == (0, None, None)
    assert e.site_departure_at.isoformat() == iso(9, 30)
    assert (e.return_delivered_at, e.return_late_s) == (None, None)
    assert e.vehicle_free_at.isoformat() == iso(9, 52)
    assert e.cost_total_rub == pytest.approx(5_200, abs=RUB)
    # с пробами: ожидание 09:30–09:40, отправление 09:43, пробы 10:03, свободен 10:05, 6 500 ₽
    assert w.return_wait_s == pytest.approx(600, abs=SEC)
    assert w.return_wait_from_at is not None and w.return_wait_to_at is not None
    assert (w.return_wait_from_at.isoformat(), w.return_wait_to_at.isoformat()) == (iso(9, 30), iso(9, 40))
    assert w.site_departure_at.isoformat() == iso(9, 43)
    assert w.return_delivered_at is not None and w.return_delivered_at.isoformat() == iso(10, 3)
    assert w.return_late_s == 0
    assert w.vehicle_free_at.isoformat() == iso(10, 5)
    assert w.cost_total_rub == pytest.approx(6_500, abs=RUB)
    for s in (e, w):
        assert (s.downtime.duration_min, s.downtime.loss_rub) == (30, 300_000)
        assert s.total_with_downtime_rub == pytest.approx((s.cost_total_rub or 0) + 300_000, abs=RUB)
        assert s.vehicle_free_at.utcoffset() == timedelta(hours=9)

    cmp = planning.compare(empty, with_return, "drone")
    assert cmp is not None
    assert cmp.cost_diff_rub == pytest.approx(1_300, abs=RUB)
    assert cmp.occupancy_diff_s == pytest.approx(780, abs=SEC)
    assert cmp.forward_delivery_diff_s == pytest.approx(0, abs=SEC)

    c = candidate(reference, r102())
    assert c.verdict == "on_time" and c.reasons == []
    assert c.pickup_at is not None and c.pickup_at.isoformat() == iso(9, 40)
    assert c.delivered_at is not None and c.delivered_at.isoformat() == iso(10, 3)
    assert c.wait_s == pytest.approx(600, abs=SEC) and c.late_s == 0
    assert c.cost_diff_rub == pytest.approx(1_300, abs=RUB) and c.occupancy_diff_s == pytest.approx(780, abs=SEC)

    conf = planning.confirmability(with_return, "drone", [], forward_request_id=101, return_request_id=102)
    assert conf.allowed and conf.blockers == [] and conf.lateness == [] and not conf.requires_lateness_acceptance


def test_reselection_accumulates_nothing(reference: Reference) -> None:
    first = variants(reference, r101(), r102())
    variants(reference, r101(), None)
    again = variants(reference, r101(), r102())
    assert first[1] is not None and again[1] is not None
    assert first[1].summary == again[1].summary
    assert first[0].summary == again[0].summary


def test_ready_before_arrival(reference: Reference) -> None:
    """Готовность проб 09:20 → ожидания нет, погрузка с 09:30."""
    _, w = variants(reference, r101(), r102(ready_at=t(9, 20)))
    assert w is not None and w.summary is not None
    assert w.summary.return_wait_s == 0 and w.summary.return_wait_from_at is None
    assert w.summary.site_departure_at.isoformat() == iso(9, 33)
    c = candidate(reference, r102(ready_at=t(9, 20)))
    assert c.verdict == "on_time" and c.wait_s == 0
    assert c.pickup_at is not None and c.pickup_at.isoformat() == iso(9, 30)


def test_return_deadline_10_00_is_late(reference: Reference) -> None:
    """Срок № 102 10:00 → опоздание 3 мин, нужно согласие."""
    late = r102(deadline_at=t(10, 0))
    c = candidate(reference, late)
    assert c.verdict == "late" and c.late_s == pytest.approx(180, abs=SEC)
    assert [f.code for f in c.reasons] == ["return_deadline_missed"] and "3 мин" in c.reasons[0].message
    _, w = variants(reference, r101(), late)
    assert w is not None
    conf = planning.confirmability(w, "drone", [], forward_request_id=101, return_request_id=102)
    assert conf.allowed and conf.requires_lateness_acceptance
    [item] = conf.lateness
    assert (item.direction, item.request_id, item.late_s) == ("return", 102, pytest.approx(180, abs=SEC))
    assert "№ 102" in planning.lateness_message(conf.lateness) and "3 мин" in planning.lateness_message(conf.lateness)


def test_indivisible_8kg_return_is_restricted(reference: Reference) -> None:
    heavy = r102(cargo=RequestCargo(name="Керн", kind="sample", units=1, weight_kg=8, divisible=False))
    c = candidate(reference, heavy)
    assert c.verdict == "restricted"
    assert [f.code for f in c.reasons] == ["unit_overweight_return"]
    assert "8 кг" in c.reasons[0].message and "5 кг" in c.reasons[0].message
    assert (c.pickup_at, c.wait_s, c.delivered_at, c.late_s, c.cost_diff_rub) == (None, None, None, None, None)
    empty, w = variants(reference, r101(), heavy)
    assert w is not None and w.summary is None and empty.summary is not None
    assert planning.compare(empty, w, "drone") is None
    blocked = planning.confirmability(w, "drone", [], forward_request_id=101, return_request_id=102)
    assert not blocked.allowed and blocked.blockers[0].code == "unit_overweight_return"
    assert planning.confirmability(empty, "drone", [], forward_request_id=101, return_request_id=None).allowed


def _three_places() -> Request:
    return r101(cargo=RequestCargo(name="Комплект", kind="part", units=3, weight_kg=9, divisible=True))


def test_three_places_three_cycles_sample_in_first(reference: Reference) -> None:
    _, w = variants(reference, _three_places(), r102(ready_at=t(9, 0)))
    assert w is not None and w.summary is not None
    assert w.summary.cycles_count == 3
    cycles = w.result.vehicles.drone.cycles or []
    assert [c.forward_units for c in cycles] == [1, 1, 1]
    assert [c.return_units for c in cycles] == [1, 0, 0]


def test_unknown_base_charging_blocks_confirmation(reference: Reference) -> None:
    sc = scenario(reference, charging_base="unknown")
    empty, w = variants(reference, _three_places(), r102(ready_at=t(9, 0)), sc)
    assert w is not None and w.summary is None and empty.summary is None
    assert w.result.vehicles.drone.status == "insufficient_data"
    conf = planning.confirmability(w, "drone", [], forward_request_id=101, return_request_id=102)
    assert not conf.allowed
    assert [f.code for f in conf.blockers] == ["base_charging_unknown"]
    assert "3 цикла" in planning.not_confirmable_message(conf.blockers)


def test_unknown_tariff_gives_null_diff_but_not_blocking(reference: Reference) -> None:
    sc = scenario(reference).model_copy(update={"vehicle_overrides": VehicleOverrides(
        drone=VehicleOverride(speed_kmh=None, tariffs=Tariffs(fixed_rub=0, per_km_rub=0, per_hour_rub=None)),
        car=None, helicopter=None,
    )})
    empty, w = variants(reference, r101(), r102(), sc)
    assert w is not None and empty.summary is not None and w.summary is not None
    assert empty.summary.cost_total_rub is None and w.summary.cost_total_rub is None
    assert w.summary.vehicle_free_at.isoformat() == iso(10, 5)  # время есть
    cmp = planning.compare(empty, w, "drone")
    assert cmp is not None and cmp.cost_diff_rub is None and cmp.occupancy_diff_s == pytest.approx(780, abs=SEC)
    c = candidate(reference, r102(), sc=sc)
    assert c.verdict == "on_time" and c.cost_diff_rub is None and c.occupancy_diff_s == pytest.approx(780, abs=SEC)
    assert planning.confirmability(w, "drone", [], forward_request_id=101, return_request_id=102).allowed


def test_confirmability_includes_plan_blockers(reference: Reference) -> None:
    north = point_by_id(reference, "pad-north")
    assert north is not None
    empty, _ = variants(reference, r101(), None)
    conf = planning.confirmability(empty, "drone", planning.plan_blockers(north), forward_request_id=101,
                                   return_request_id=None)
    assert not conf.allowed and conf.blockers[0].code == "plan_origin_not_base"


# ---------------------------------------------------------------------------
# Отпечаток
# ---------------------------------------------------------------------------


def _fingerprint(reference: Reference, result: CalculationResult, variant: PlanVariant, version: int = 1) -> str:
    selection = PlanSelection.model_validate({
        "forward": {"id": 101, "version": version}, "return_choice": {"kind": "request", "id": 102, "version": 1},
        "mode": "drone", "start_at": START.isoformat(), "scenario": scenario(reference).model_dump(mode="json"),
    })
    return planning.fingerprint(formula_version="1.0.0", selection=selection, vehicle_id="drone-5",
                                resolved=result.resolved, chosen=variant, mode="drone")


def test_fingerprint_is_deterministic_and_sensitive(reference: Reference) -> None:
    _, w1 = variants(reference, r101(), r102())
    _, w2 = variants(reference, r101(), r102())
    _, late = variants(reference, r101(), r102(deadline_at=t(10, 0)))
    assert w1 is not None and w2 is not None and late is not None
    fp = _fingerprint(reference, w1.result, w1)
    assert fp == _fingerprint(reference, w2.result, w2)  # время расчёта в отпечаток не входит
    assert len(fp) == 64
    assert fp != _fingerprint(reference, w1.result, w1, version=2)
    assert fp != _fingerprint(reference, late.result, late)


def test_default_scenario_prefers_detour_around_comms_gap(reference: Reference) -> None:
    """Прямой маршрут пересекает зону без связи — по умолчанию обход, связь по нему; без зоны — напрямую."""
    base, north, east = (point_by_id(reference, i) for i in ("base", "pad-north", "pad-east"))
    assert base is not None and north is not None and east is not None
    sc = default_scenario(reference, base, north, resolve.air_route_for(reference, base, north))
    assert sc.drone_route == "detour"
    assert sc.infrastructure.connectivity == "full"
    sc = default_scenario(reference, base, east, resolve.air_route_for(reference, base, east))
    assert sc.drone_route == "direct"
