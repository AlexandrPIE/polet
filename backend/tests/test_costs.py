"""Стоимость, простой, сравнение, рекомендация, порог (ARCHITECTURE §7.5–7.7, §14 «test_costs.py»)."""

from datetime import UTC, datetime

import pytest

from app.domain import costs, engine
from app.domain.models import Downtime, Reference, Tariffs, VehicleResult
from tests.engine_factories import leg, make_resolved

AT = datetime(2026, 12, 5, tzinfo=UTC)
RUB = 0.01


def result(mode: str = "drone", *, status: str = "pass", cost: float | None = 1000.0, t: float | None = 600.0,
           total: float | None = None, loss: float | None = 0.0) -> VehicleResult:
    """Минимальный результат для функций сравнения (остальные поля — null)."""
    passing = status == "pass"
    return VehicleResult(
        mode=mode, vehicle_id=mode, status=status, findings=[],  # type: ignore[arg-type]
        route_distance_m=None, effective_speed_kmh=None, usable_range_m=None, cycles_count=None, cycles=None,
        first_forward_delivery_s=t if passing else None, last_forward_delivery_s=t if passing else None,
        return_pickup_s=None, return_wait_s=None, return_delivered_s=None, returned_to_base_s=None, completed_s=None,
        cost_total_rub=cost if passing else None, cost_per_unit_rub=None,
        load_factor_forward=None, load_factor_return=None,
        deadline_met=None, forward_late_s=None, return_deadline_met=None, return_late_s=None,
        downtime=Downtime(applies=True, duration_min=10, rate_rub_per_min=None if loss is None else 0,
                          loss_rub=loss) if passing else None,
        total_with_downtime_rub=(total if total is not None else cost) if passing else None,
        vs_car=None,
    )


# ---------------------------------------------------------------------------
# Стоимость цикла и итоги
# ---------------------------------------------------------------------------


def test_cycle_cost() -> None:
    # 2 800 + 160 ₽/км × 20 км + 1 500 ₽/ч × 0,5 ч
    assert costs.cycle_cost_rub(Tariffs(fixed_rub=2800, per_km_rub=160, per_hour_rub=1500), 20_000, 1800) == 6750


@pytest.mark.parametrize("missing", ["fixed_rub", "per_km_rub", "per_hour_rub"])
def test_null_tariff_gives_null(missing: str) -> None:
    t = Tariffs(**{"fixed_rub": 1.0, "per_km_rub": 1.0, "per_hour_rub": 1.0, missing: None})
    assert costs.cycle_cost_rub(t, 10_000, 600) is None


def test_zero_tariff_is_a_number() -> None:
    assert costs.cycle_cost_rub(Tariffs(fixed_rub=0, per_km_rub=0, per_hour_rub=0), 10_000, 600) == 0
    assert costs.cycle_cost_rub(Tariffs(fixed_rub=0, per_km_rub=0, per_hour_rub=6000), 0, 3120) == pytest.approx(5200)


def test_cost_total_and_per_unit() -> None:
    assert costs.cost_total_rub([100.0, 250.5]) == 350.5
    assert costs.cost_total_rub([100.0, None]) is None
    assert costs.cost_total_rub([]) is None
    assert costs.cost_per_unit_rub(350.0, 7) == 50
    assert costs.cost_per_unit_rub(None, 7) is None
    assert costs.cost_per_unit_rub(350.0, 0) is None  # деления на ноль нет


# ---------------------------------------------------------------------------
# Простой
# ---------------------------------------------------------------------------


def test_downtime_46_min_times_5000() -> None:
    d = costs.downtime(True, 5_000, 45 * 60 + 1)  # 45 мин 1 с → 46 мин
    assert (d.duration_min, d.rate_rub_per_min, d.loss_rub) == (46, 5_000, 230_000)


@pytest.mark.parametrize(
    ("seconds", "minutes"),
    [(0, 0), (1, 1), (60, 1), (61, 2), (1_800, 30), (1_800.0000082, 30), (1_800.01, 31), (1632.231, 28)],
)
def test_downtime_minutes_ceil(seconds: float, minutes: int) -> None:
    assert costs.downtime_minutes(seconds) == minutes


def test_downtime_three_cases() -> None:
    none = costs.downtime(False, None, 1_800)
    assert (none.applies, none.rate_rub_per_min, none.loss_rub, none.duration_min) == (False, None, 0, 30)
    unknown = costs.downtime(True, None, 1_800)
    assert (unknown.applies, unknown.rate_rub_per_min, unknown.loss_rub) == (True, None, None)
    zero = costs.downtime(True, 0, 1_800)
    assert zero.loss_rub == 0 and zero.rate_rub_per_min == 0  # заданный ноль
    assert costs.downtime(True, 10_000, 1_800).loss_rub == 300_000


def test_total_with_downtime() -> None:
    assert costs.total_with_downtime_rub(100.0, 300.0) == 400
    assert costs.total_with_downtime_rub(None, 300.0) is None
    assert costs.total_with_downtime_rub(100.0, None) is None
    assert costs.total_with_downtime_rub(100.0, 0.0) == 100


# ---------------------------------------------------------------------------
# Сравнение с автомобилем, рекомендация, порог
# ---------------------------------------------------------------------------


def test_vs_car() -> None:
    v = costs.vs_car(result(cost=1200, t=300), result("car", cost=1000, t=900))
    assert (v.cost_diff_rub, v.time_diff_s) == (200, -600)
    v2 = costs.vs_car(result(cost=None, t=300), result("car", cost=1000, t=900))
    assert (v2.cost_diff_rub, v2.time_diff_s) == (None, -600)
    v3 = costs.vs_car(result(), result("car", status="insufficient_data"))
    assert (v3.cost_diff_rub, v3.time_diff_s, v3.total_diff_rub) == (None, None, None)
    v4 = costs.vs_car(result(cost=1200, total=50_000), result("car", cost=1000, total=207_000))
    assert v4.total_diff_rub == -157_000  # итог с простоем: дрон дешевле автомобиля
    v5 = costs.vs_car(result(cost=None), result("car", total=207_000))
    assert v5.total_diff_rub is None  # итог дрона неизвестен — не ноль


def test_drone_advantage() -> None:
    adv = costs.drone_advantage({
        "drone": result(cost=1200, t=300, total=50_000),
        "car": result("car", cost=1000, t=900, total=207_000),
        "helicopter": result("helicopter", cost=9000, t=600, total=40_000),
    })
    assert adv.car is not None
    assert (adv.car.total_saving_rub, adv.car.time_saving_s, adv.car.cost_saving_rub) == (157_000, 600, -200)
    assert adv.helicopter is not None
    assert adv.helicopter.total_saving_rub == -10_000  # вертолёт с простоем дешевле — выгода отрицательная
    no_heli = costs.drone_advantage({
        "drone": result(total=50_000),
        "car": result("car", cost=None),
        "helicopter": result("helicopter", status="fail"),
    })
    assert no_heli.helicopter is None  # вертолёт не проходит проверку — сравнения нет
    assert no_heli.car is not None and no_heli.car.total_saving_rub is None  # итог автомобиля неизвестен — не ноль
    with_loss = costs.drone_advantage({
        "drone": result(cost=1200, loss=40_000, total=41_200),
        "car": result("car", cost=1000, loss=150_000, total=151_000),
        "helicopter": result("helicopter", loss=None),
    })
    assert with_loss.car is not None and with_loss.car.downtime_saving_rub == 110_000
    assert with_loss.helicopter is not None and with_loss.helicopter.downtime_saving_rub is None  # ставка неизвестна
    assert costs.vs_car(result(loss=40_000), result("car", loss=150_000)).downtime_diff_rub == -110_000
    failing_drone = costs.drone_advantage({
        "drone": result(status="fail"), "car": result("car"), "helicopter": result("helicopter"),
    })
    assert (failing_drone.car, failing_drone.helicopter) == (None, None)


def test_break_even_computed() -> None:
    be = costs.break_even(result(cost=8_115.35, t=27.20 * 60), result("car", cost=5_186.60, t=43.28 * 60))
    assert be.rate_rub_per_min == pytest.approx(182.14, abs=RUB)
    assert "182" in be.note


@pytest.mark.parametrize(
    ("drone", "car", "fragment"),
    [
        (result(status="fail"), result("car"), "дрон не проходит"),
        (result(), result("car", status="insufficient_data"), "для автомобиля не хватает данных"),
        (result(status="fail"), result("car", status="fail"), "дрон и автомобиль"),
        (result(cost=None), result("car"), "стоимость перевозки неизвестна"),
        (result(cost=2000, t=900), result("car", cost=1000, t=600), "дрон не быстрее"),
        (result(cost=2000, t=600), result("car", cost=1000, t=600), "дрон не быстрее"),
        (result(cost=900, t=300), result("car", cost=1000, t=600), "и быстрее, и не дороже"),
    ],
)
def test_break_even_not_computed(drone: VehicleResult, car: VehicleResult, fragment: str) -> None:
    be = costs.break_even(drone, car)
    assert be.rate_rub_per_min is None
    assert fragment in be.note


@pytest.mark.parametrize(
    ("drone_status", "car_status", "note"),
    [
        ("fail", "pass", "Порог не считается: дрон не проходит проверку модели"),
        ("insufficient_data", "pass", "Порог не считается: для дрона не хватает данных"),
        ("pass", "fail", "Порог не считается: автомобиль не проходит проверку модели"),
        ("pass", "insufficient_data", "Порог не считается: для автомобиля не хватает данных"),
        ("fail", "fail", "Порог не считается: дрон и автомобиль не проходят проверку модели"),
        ("insufficient_data", "insufficient_data", "Порог не считается: для дрона и автомобиля не хватает данных"),
        ("fail", "insufficient_data", "Порог не считается: дрон не проходит проверку модели, для автомобиля не хватает данных"),
        ("insufficient_data", "fail", "Порог не считается: автомобиль не проходит проверку модели, для дрона не хватает данных"),
    ],
)
def test_break_even_note_by_status(drone_status: str, car_status: str, note: str) -> None:
    """«Мало данных» — не «не проходит проверку»: формулировка порога зависит от статуса."""
    be = costs.break_even(result(status=drone_status), result("car", status=car_status))
    assert (be.rate_rub_per_min, be.note) == (None, note)


def test_recommendation_min_total() -> None:
    rec = costs.recommend({
        "drone": result(total=300_000), "car": result("car", total=200_000),
        "helicopter": result("helicopter", total=900_000),
    })
    assert rec.mode == "car"
    assert rec.reason.startswith("Автомобиль")


def test_recommendation_none() -> None:
    rec = costs.recommend({
        "drone": result(status="fail"), "car": result("car", status="insufficient_data"),
        "helicopter": result("helicopter", status="fail"),
    })
    assert rec.mode is None and "ни один" in rec.reason
    rec2 = costs.recommend({
        "drone": result(cost=None, total=None), "car": result("car", status="fail"),
        "helicopter": result("helicopter", status="fail"),
    })
    assert rec2.mode is None and "неизвестны" in rec2.reason


# ---------------------------------------------------------------------------
# Через ядро
# ---------------------------------------------------------------------------


def test_car_recommended_while_drone_passes(reference: Reference) -> None:
    """Без простоя дешевле автомобиль (5 186,60 ₽ против 8 115 ₽), хотя дрон проходит проверку."""
    r = engine.calculate(make_resolved(reference, downtime_applies=False), calculated_at=AT)
    assert r.vehicles.drone.status == "pass"
    assert r.recommendation.mode == "car"
    d = r.vehicles.drone.downtime
    assert d is not None and (d.applies, d.rate_rub_per_min, d.loss_rub) == (False, None, 0)
    assert r.vehicles.car.total_with_downtime_rub == pytest.approx(5_186.60, abs=RUB)
    # порог ставки при этом считается: дрон быстрее и дороже
    assert r.break_even.rate_rub_per_min is not None


def test_unknown_rate_gives_null_loss(reference: Reference) -> None:
    r = engine.calculate(make_resolved(reference, downtime_rate_rub_per_min=None), calculated_at=AT)
    for v in (r.vehicles.drone, r.vehicles.car, r.vehicles.helicopter):
        assert v.downtime is not None
        assert v.downtime.loss_rub is None and v.downtime.duration_min > 0
        assert v.total_with_downtime_rub is None
        assert v.cost_total_rub is not None
        assert "downtime_rate_unknown" in [f.code for f in v.findings]
    assert r.recommendation.mode is None


def test_cost_per_unit_and_load_factor(reference: Reference) -> None:
    r = engine.calculate(
        make_resolved(reference, forward=leg(units=7, weight_kg=70, divisible=True), return_cargo=None),
        calculated_at=AT,
    )
    d = r.vehicles.drone
    assert d.cycles_count == 3
    assert d.cost_total_rub == pytest.approx(sum(c.cost_rub for c in d.cycles or []))  # type: ignore[misc]
    assert d.cost_per_unit_rub == pytest.approx(d.cost_total_rub / 7)  # type: ignore[operator]
    assert d.load_factor_forward == pytest.approx(70 / 90)
    assert d.load_factor_return == 0
    # каждый цикл — выезд + пробег туда и обратно + почасовая часть
    c = (d.cycles or [])[0]
    assert c.distance_m == pytest.approx(2 * r.resolved.air_route.distance_m)
    assert c.cost_rub == pytest.approx(2800 + 160 * c.distance_m / 1000 + 1500 * (c.end_s - c.phases[0].start_s) / 3600)


def test_downtime_vs_best() -> None:
    """У лучшего варианта потерь сверх лучшего нет; у остальных — разность потерь; без рекомендации — нет данных."""
    results = {
        "drone": result(loss=120_000),
        "car": result("car", loss=280_000),
        "helicopter": result("helicopter", status="fail"),
    }
    best = costs.downtime_vs_best(results, "drone")  # type: ignore[arg-type]
    assert (best.drone, best.car, best.helicopter) == (None, 160_000, None)
    none = costs.downtime_vs_best(results, None)  # type: ignore[arg-type]
    assert (none.drone, none.car, none.helicopter) == (None, None, None)
    unknown = costs.downtime_vs_best({**results, "car": result("car", loss=None)}, "drone")  # type: ignore[arg-type]
    assert unknown.car is None  # ставка неизвестна — не ноль
