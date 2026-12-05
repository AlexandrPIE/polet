"""Расписание циклов (ARCHITECTURE §7.4, §14 «test_schedule.py»)."""

from datetime import UTC, datetime

import pytest

from app.domain import engine, schedule
from app.domain.checks import LegPlan, check_cargo
from app.domain.models import LegCargo, Reference, VehicleResult
from tests.engine_factories import leg, make_resolved, plan_resolved, request_102

AT = datetime(2026, 12, 5, tzinfo=UTC)
SEC = 0.1


def drone(resolved) -> VehicleResult:  # type: ignore[no-untyped-def]
    return engine.calculate(resolved, calculated_at=AT).vehicles.drone


def kinds(v: VehicleResult, i: int) -> list[str]:
    return [p.kind for p in (v.cycles or [])[i].phases]


def timing(**kw: float | None) -> schedule.LegTiming:
    base: dict = dict(leg_m=10_000.0, speed_mps=10.0, prep_s=60.0, unload_s=30.0, load_s=20.0, handover_s=10.0,
                      service_s=40.0, site_charge_s=None)
    base.update(kw)
    return schedule.LegTiming(**base)


def plans(fwd: LegCargo, ret: LegCargo | None, payload: float) -> tuple[LegPlan, LegPlan | None]:
    cargo = check_cargo(fwd, ret, payload)
    assert cargo.forward is not None
    return cargo.forward, cargo.ret


# ---------------------------------------------------------------------------
# Чистые функции расписания
# ---------------------------------------------------------------------------


def test_single_cycle_phases_and_moments() -> None:
    fwd = leg(units=1, weight_kg=2)
    fp, _ = plans(fwd, None, 5)
    cycles = schedule.build_cycles(timing(), fwd, fp, None, None)
    assert len(cycles) == 1
    c = cycles[0]
    assert [p.kind for p in c.phases] == ["prep", "outbound", "unload", "inbound", "service"]
    assert c.forward_delivered_s == 60 + 1000 + 30
    assert c.site_departure_s == 1090 and c.landed_s == 2090
    assert c.return_delivered_s is None
    assert c.end_s == 2130 and c.duration_s == 2130
    assert c.distance_m == 20_000
    # фазы идут без разрывов
    for a, b in zip(c.phases, c.phases[1:], strict=False):
        assert a.end_s == b.start_s
    s = schedule.summarize(cycles)
    assert (s.first_forward_delivery_s, s.last_forward_delivery_s) == (1090, 1090)
    assert (s.return_pickup_s, s.return_wait_s, s.return_delivered_s) == (None, 0, None)
    assert (s.returned_to_base_s, s.completed_s) == (2090, 2130)


def test_cycles_are_sequential() -> None:
    fwd = leg(weight_kg=12, divisible=True)
    fp, _ = plans(fwd, None, 5)
    cycles = schedule.build_cycles(timing(), fwd, fp, None, None)
    assert [c.index for c in cycles] == [1, 2, 3]
    assert cycles[1].start_s == cycles[0].end_s and cycles[2].start_s == cycles[1].end_s


def test_site_charge_phase_after_unload() -> None:
    fwd = leg(units=1, weight_kg=2)
    ret = leg(units=1, weight_kg=1, ready_s=0)
    fp, rp = plans(fwd, ret, 5)
    c = schedule.build_cycles(timing(site_charge_s=500.0), fwd, fp, ret, rp)[0]
    assert [p.kind for p in c.phases] == [
        "prep", "outbound", "unload", "site_charge", "load", "inbound", "handover", "service",
    ]
    # ожидание груза считается от конца зарядки: зарядка кончается на 1 590 с, груз готов на 1 800 с
    ret_late = leg(units=1, weight_kg=1, ready_s=1_800)
    c2 = schedule.build_cycles(timing(site_charge_s=500.0), fwd, fp, ret_late, rp)[0]
    wait = next(p for p in c2.phases if p.kind == "wait_return")
    assert (wait.start_s, wait.end_s) == (1_590, 1_800)


@pytest.mark.parametrize(
    ("delivered", "deadline", "met", "late"),
    [
        (100.0, None, None, None),
        (None, 100.0, None, None),
        (100.0, 100.0, True, 0.0),
        (100.0, 160.0, True, 0.0),
        (280.0, 100.0, False, 180.0),
        (100.0, 0.0, False, 100.0),  # срок истёк в момент планирования
        (100.0, -60.0, False, 160.0),  # срок истёк до старта
        (100.0000001, 100.0, True, 0.0),  # погрешность деления — не опоздание
    ],
)
def test_deadline_status(delivered: float | None, deadline: float | None, met: bool | None,
                         late: float | None) -> None:
    status = schedule.deadline_status(delivered, deadline)
    assert status.met is met
    assert status.late_s == late


# ---------------------------------------------------------------------------
# Сценарии §14 через ядро
# ---------------------------------------------------------------------------


def test_one_cycle(reference: Reference) -> None:
    d = drone(make_resolved(reference, return_cargo=None))
    assert d.cycles_count == 1
    assert kinds(d, 0) == ["prep", "outbound", "unload", "inbound", "service"]
    assert d.first_forward_delivery_s == d.last_forward_delivery_s


@pytest.mark.parametrize(("weight", "expected"), [(60, [1, 1]), (90, [1, 1, 1])])
def test_divisible_two_and_three_cycles(reference: Reference, weight: float, expected: list[int]) -> None:
    """drone-30 (30 кг): делимый груз — по одной части не тяжелее 30 кг за рейс."""
    d = drone(make_resolved(reference, forward=leg(weight_kg=weight, divisible=True), return_cargo=None))
    assert d.cycles_count == len(expected)
    assert [c.forward_units for c in d.cycles or []] == expected
    assert d.first_forward_delivery_s < d.last_forward_delivery_s  # type: ignore[operator]
    assert d.load_factor_forward == pytest.approx(weight / (len(expected) * 30))


def test_equal_parts_by_weight(reference: Reference) -> None:
    """70 кг, делимый, предел 30 кг: три равные части по 23,33 кг (количество мест не важно)."""
    d = drone(make_resolved(reference, forward=leg(units=7, weight_kg=70, divisible=True), return_cargo=None))
    cycles = d.cycles or []
    assert [c.forward_units for c in cycles] == [1, 1, 1]
    assert [c.forward_kg for c in cycles] == pytest.approx([70 / 3] * 3)
    assert sum(c.forward_kg for c in cycles) == pytest.approx(70)


def test_more_return_trips_than_forward(reference: Reference) -> None:
    """Прямой груз — один рейс, обратный — 12 кг делимый при пределе 5 кг: три цикла, в 2-м и 3-м туда порожнее."""
    d = drone(plan_resolved(reference, return_cargo=leg(units=3, weight_kg=12, divisible=True, ready_s=0)))
    assert d.status == "pass" and d.cycles_count == 3
    cycles = d.cycles or []
    assert [c.forward_units for c in cycles] == [1, 0, 0]
    assert [c.return_units for c in cycles] == [1, 1, 1]
    assert [c.forward_delivered_s is None for c in cycles] == [False, True, True]
    for i in (1, 2):
        assert kinds(d, i) == ["prep", "outbound", "load", "inbound", "handover", "service"]
    assert d.first_forward_delivery_s == d.last_forward_delivery_s == cycles[0].forward_delivered_s
    assert d.return_delivered_s == cycles[2].return_delivered_s
    assert d.load_factor_return == pytest.approx(12 / 15)


def test_return_wait_in_first_cycle_shifts_next_cycles(reference: Reference) -> None:
    forward = leg(weight_kg=12, divisible=True, deadline_s=2_700)
    late = drone(plan_resolved(reference, forward=forward, return_cargo=request_102(ready_s=2_400)))
    empty = drone(plan_resolved(reference, forward=forward, return_cargo=None))
    assert late.cycles_count == empty.cycles_count == 3
    lc, ec = late.cycles or [], empty.cycles or []
    assert kinds(late, 0).count("wait_return") == 1
    assert late.return_wait_s == pytest.approx(600, abs=SEC)
    # первая передача не меняется, следующие сдвигаются на ожидание + погрузку (передача на базе — 0 мин)
    assert lc[0].forward_delivered_s == pytest.approx(ec[0].forward_delivered_s)
    shift = 600 + 3 * 60
    for i in (1, 2):
        assert lc[i].forward_delivered_s == pytest.approx(ec[i].forward_delivered_s + shift, abs=SEC)  # type: ignore[operator]
    assert late.last_forward_delivery_s == pytest.approx(empty.last_forward_delivery_s + shift, abs=SEC)  # type: ignore[operator]
    w = next(f for f in late.findings if f.code == "return_wait")
    assert w.data["cycles"] == [1] and w.data["delayed_forward_cycles"] == [2, 3]
    assert "циклах 2, 3 сдвигается" in w.message


def test_return_ready_after_arrival_waits(reference: Reference) -> None:
    d = drone(plan_resolved(reference, return_cargo=request_102(ready_s=2_000)))
    assert d.return_wait_s == pytest.approx(200, abs=SEC)
    assert d.return_pickup_s == pytest.approx(2_000, abs=SEC)


def test_return_ready_before_arrival_no_wait(reference: Reference) -> None:
    d = drone(plan_resolved(reference, return_cargo=request_102(ready_s=0)))
    assert d.return_wait_s == 0
    assert "wait_return" not in kinds(d, 0)
    assert d.return_pickup_s == pytest.approx(1_800, abs=SEC)


def test_return_places_not_loaded_twice(reference: Reference) -> None:
    """Обратный 10 кг при пределе 5 кг — две части по 5 кг; прямого — три рейса; части в циклах 1–2, по разу."""
    forward = leg(weight_kg=12, divisible=True)
    ret = leg(units=5, weight_kg=10, divisible=True, ready_s=0)
    d = drone(plan_resolved(reference, forward=forward, return_cargo=ret))
    cycles = d.cycles or []
    assert [c.return_units for c in cycles] == [1, 1, 0]
    assert [c.return_kg for c in cycles] == pytest.approx([5, 5, 0])
    assert sum(kinds(d, i).count("load") for i in range(3)) == 2
    # если обратного груза больше нет — плечо порожнее и погрузки нет
    d2 = drone(plan_resolved(reference, forward=forward, return_cargo=leg(units=1, weight_kg=2, ready_s=0)))
    assert [c.return_units for c in d2.cycles or []] == [1, 0, 0]
    assert [kinds(d2, i).count("load") for i in range(3)] == [1, 0, 0]
    assert next(f for f in d2.findings if f.code == "empty_return").data["cycles"] == [2, 3]


def test_wait_for_forward_cargo(reference: Reference) -> None:
    """Прямой груз готов через 1 000 с, подготовка drone-5 — 300 с: ожидание 700 с после подготовки."""
    forward = leg(units=1, weight_kg=4, divisible=False, ready_s=1_000, deadline_s=2_700)
    d = drone(plan_resolved(reference, forward=forward, return_cargo=None))
    assert kinds(d, 0)[:3] == ["prep", "wait_forward", "outbound"]
    wait = (d.cycles or [])[0].phases[1]
    assert (wait.start_s, wait.end_s) == (300, 1_000)
    assert d.last_forward_delivery_s == pytest.approx(1_000 + 1_200 + 300, abs=SEC)
    assert d.deadline_met is True
    f = next(f for f in d.findings if f.code == "forward_wait")
    assert f.severity == "risk" and f.data["wait_s"] == pytest.approx(700)
    # готов раньше конца подготовки — ожидания нет
    early = drone(plan_resolved(reference, forward=leg(units=1, weight_kg=4, ready_s=200), return_cargo=None))
    assert "wait_forward" not in kinds(early, 0)


def test_three_places_one_sample(reference: Reference) -> None:
    """Делимый груз 12 кг при пределе 5 кг и одна проба — три цикла по 4 кг, проба в первом."""
    forward = leg(weight_kg=12, divisible=True)
    d = drone(plan_resolved(reference, forward=forward, return_cargo=request_102(ready_s=0)))
    cycles = d.cycles or []
    assert d.cycles_count == 3
    assert [(c.forward_units, c.return_units) for c in cycles] == [(1, 1), (1, 0), (1, 0)]
    assert d.return_delivered_s == cycles[0].return_delivered_s


def test_mass_checked_per_leg(reference: Reference) -> None:
    """4 кг туда и 2 кг обратно при пределе 5 кг — один цикл."""
    d = drone(plan_resolved(reference, return_cargo=request_102(ready_s=0)))
    assert d.cycles_count == 1
    c = (d.cycles or [])[0]
    assert (c.forward_kg, c.return_kg) == (4, 2)
