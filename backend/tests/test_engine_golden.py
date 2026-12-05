"""Контрольные примеры ядра: ARCHITECTURE §7.8, §15.8 и сценарии точек §5.1, погода «Неблагоприятная»."""

from datetime import UTC, datetime

import pytest

from app.domain import engine
from app.domain.models import CalculationResult, Reference, VehicleResult
from tests.engine_factories import (
    leg,
    make_resolved,
    plan_resolved,
    request_101,
    request_102,
    road_route,
)

RUB = 0.01
SEC = 0.1
AT = datetime(2026, 12, 5, 0, 0, tzinfo=UTC)

DOC_AIR_M = 11_203.9
"""Воздушное плечо base → pad-north, как оно записано в §7.8. Настоящее — 11 203,85 м (``build_air_route``).

Расхождение документа: строка дрона (8 115,35 ₽) посчитана от 11 203,9 м, а строка вертолёта (187 583,47 ₽) —
от 11 203,85 м; при 11 203,9 м вертолёт стоит 187 583,51 ₽, при 11 203,85 м дрон — 8 115,33 ₽. Ни одна длина
не даёт обе строки с допуском 0,01 ₽, поэтому строка дрона проверяется на длине из документа, строка вертолёта —
на настоящей; обе длины плюс настоящий результат дрона проверены отдельно ниже."""


def calc(resolved) -> CalculationResult:  # type: ignore[no-untyped-def]
    result = engine.calculate(resolved, calculated_at=AT)
    # результат соответствует контракту целиком
    CalculationResult.model_validate(result.model_dump())
    return result


def minutes(v: float | None) -> float:
    assert v is not None
    return v / 60


def phase_kinds(v: VehicleResult, cycle: int = 0) -> list[str]:
    assert v.cycles is not None
    return [p.kind for p in v.cycles[cycle].phases]


def codes(v: VehicleResult) -> list[str]:
    return [f.code for f in v.findings]


# ---------------------------------------------------------------------------
# §7.8 Контрольный пример: демо-расчёт, дорожное плечо 14 140 м
# ---------------------------------------------------------------------------


@pytest.fixture
def demo(reference: Reference) -> CalculationResult:
    return calc(make_resolved(reference, air_distance_m=DOC_AIR_M))


@pytest.fixture
def demo_real(reference: Reference) -> CalculationResult:
    return calc(make_resolved(reference))


def _expected_schedule_s(travel_s: float, prep: float, unload: float, load: float, handover: float,
                         service: float, return_ready_s: float) -> dict[str, float]:
    arrive = prep * 60 + travel_s
    delivered = arrive + unload * 60
    load_start = max(delivered, return_ready_s)
    landed = load_start + load * 60 + travel_s
    handed = landed + handover * 60
    return {
        "arrive": arrive, "delivered": delivered, "wait": load_start - delivered, "landed": landed,
        "handed": handed, "end": handed + service * 60,
    }


@pytest.mark.parametrize(
    ("mode", "doc_air", "speed_kmh", "times", "table_min", "cost", "downtime_min", "total"),
    [
        ("drone", True, 60, (12, 4, 4, 4, 10),
         (11.20, 23.20, 27.20, 12.80, 55.20, 59.20, 69.20), 8_115.35, 28, 288_115),
        ("car", False, 30, (10, 5, 5, 5, 10),
         (28.28, 38.28, 43.28, 0, 76.56, 81.56, 91.56), 5_186.60, 44, 445_187),
        ("helicopter", False, 200, (45, 10, 10, 10, 30),
         (3.36, 48.36, 58.36, 0, 71.72, 81.72, 111.72), 187_583.47, 59, 777_583),
    ],
)
def test_control_example_7_8(
    demo: CalculationResult, demo_real: CalculationResult, mode: str, doc_air: bool, speed_kmh: float,
    times: tuple[float, ...], table_min: tuple[float, ...], cost: float, downtime_min: int, total: float,
) -> None:
    result = demo if doc_air else demo_real
    v: VehicleResult = getattr(result.vehicles, mode)
    leg_m = 14_140.0 if mode == "car" else result.resolved.air_route.distance_m
    assert v.route_distance_m == leg_m
    assert v.status == "pass"
    assert v.cycles_count == 1
    travel = leg_m / (speed_kmh / 3.6)
    exp = _expected_schedule_s(travel, *times, return_ready_s=2400)
    cycle = v.cycles[0]  # type: ignore[index]

    # секунды — с допуском 0,1 с от правил §7.4
    assert cycle.phases[1].end_s == pytest.approx(exp["arrive"], abs=SEC)
    assert v.first_forward_delivery_s == pytest.approx(exp["delivered"], abs=SEC)
    assert v.last_forward_delivery_s == pytest.approx(exp["delivered"], abs=SEC)
    assert v.return_wait_s == pytest.approx(exp["wait"], abs=SEC)
    assert v.returned_to_base_s == pytest.approx(exp["landed"], abs=SEC)
    assert v.return_delivered_s == pytest.approx(exp["handed"], abs=SEC)
    assert v.completed_s == pytest.approx(exp["end"], abs=SEC)

    # таблица документа — в минутах с двумя знаками
    one_way, arrive, delivered, wait, landed, handed, end = table_min
    assert minutes(travel) == pytest.approx(one_way, abs=0.005)
    assert minutes(cycle.phases[1].end_s) == pytest.approx(arrive, abs=0.005)
    assert minutes(v.last_forward_delivery_s) == pytest.approx(delivered, abs=0.005)
    assert minutes(v.return_wait_s) == pytest.approx(wait, abs=0.005)
    assert minutes(v.returned_to_base_s) == pytest.approx(landed, abs=0.005)
    assert minutes(v.return_delivered_s) == pytest.approx(handed, abs=0.005)
    assert minutes(v.completed_s) == pytest.approx(end, abs=0.005)

    assert v.cost_total_rub == pytest.approx(cost, abs=RUB)
    assert v.downtime is not None
    assert (v.downtime.duration_min, v.downtime.rate_rub_per_min) == (downtime_min, 10_000)
    assert v.downtime.loss_rub == downtime_min * 10_000
    assert v.total_with_downtime_rub == pytest.approx(total, abs=0.5)
    assert v.cost_per_unit_rub == pytest.approx(cost / 2, abs=RUB)


def test_control_example_7_8_recommendation_and_break_even(demo: CalculationResult) -> None:
    assert demo.recommendation.mode == "drone"
    assert demo.break_even.rate_rub_per_min is not None
    assert demo.break_even.rate_rub_per_min == pytest.approx((8_115.35 - 5_186.60) / (43.28 - 27.20), abs=0.5)
    assert round(demo.break_even.rate_rub_per_min) == 182
    d = demo.vehicles.drone
    assert d.vs_car is not None and d.vs_car.cost_diff_rub == pytest.approx(8_115.35 - 5_186.60, abs=RUB)
    assert d.vs_car.time_diff_s == pytest.approx((27.20 - 43.28) * 60, abs=0.5)
    car = demo.vehicles.car
    assert d.total_with_downtime_rub is not None and car.total_with_downtime_rub is not None
    assert d.vs_car.total_diff_rub == pytest.approx(d.total_with_downtime_rub - car.total_with_downtime_rub, abs=RUB)
    assert d.vs_car.total_diff_rub < 0  # с простоем дрон дешевле автомобиля
    assert car.vs_car is None
    adv = demo.drone_advantage.car
    assert adv is not None and adv.total_saving_rub == pytest.approx(-d.vs_car.total_diff_rub, abs=RUB)
    assert adv.time_saving_s == pytest.approx(-d.vs_car.time_diff_s, abs=0.5)
    # снимок без поля (сохранён раньше) читается: выгода восстанавливается из итогов
    old = demo.model_dump(mode="json")
    del old["drone_advantage"]
    restored = CalculationResult.model_validate(old)
    assert restored.drone_advantage == demo.drone_advantage
    # потери от простоя — отдельно от перевозки; старый снимок без новых полей их восстанавливает
    assert d.downtime is not None and car.downtime is not None
    assert adv.downtime_saving_rub == pytest.approx(car.downtime.loss_rub - d.downtime.loss_rub, abs=RUB)
    assert d.vs_car.downtime_diff_rub == pytest.approx(-adv.downtime_saving_rub, abs=RUB)
    older = demo.model_dump(mode="json")
    for rival in ("car", "helicopter"):
        if older["drone_advantage"][rival] is not None:
            del older["drone_advantage"][rival]["downtime_saving_rub"]
    del older["vehicles"]["drone"]["vs_car"]["downtime_diff_rub"]
    again = CalculationResult.model_validate(older)
    assert again.drone_advantage == demo.drone_advantage
    assert again.vehicles.drone.vs_car == d.vs_car
    # потери сверх лучшего: у рекомендованного дрона — нет, у автомобиля — разность потерь; старый снимок восстанавливает
    assert demo.recommendation.mode == "drone"
    assert demo.downtime_vs_best.drone is None
    assert demo.downtime_vs_best.car == pytest.approx(car.downtime.loss_rub - d.downtime.loss_rub, abs=RUB)
    oldest = demo.model_dump(mode="json")
    del oldest["downtime_vs_best"]
    assert CalculationResult.model_validate(oldest).downtime_vs_best == demo.downtime_vs_best
    for cycle in d.cycles or []:
        for phase in cycle.phases:
            assert phase.duration_s == pytest.approx(phase.end_s - phase.start_s)
    assert phase_kinds(d) == ["prep", "outbound", "unload", "wait_return", "load", "inbound", "handover", "service"]
    assert "return_wait" in codes(d)
    assert demo.formula_version == "1.1.0"
    assert demo.calculated_at == AT


def test_control_example_7_8_real_air_distance(reference: Reference) -> None:
    """Настоящее воздушное плечо 11 203,85 м; в документе оно округлено до 11 203,9 м. Разница в стоимости
    дрона — 0,02 ₽ (8 115,33 против 8 115,35), во времени — 0,003 с."""
    r = calc(make_resolved(reference))
    assert r.resolved.air_route.distance_m == pytest.approx(11_203.85, abs=0.01)
    assert r.vehicles.drone.cost_total_rub == pytest.approx(8_115.33, abs=RUB)
    assert r.vehicles.helicopter.cost_total_rub == pytest.approx(187_583.47, abs=RUB)
    doc = calc(make_resolved(reference, air_distance_m=DOC_AIR_M))
    assert doc.vehicles.helicopter.cost_total_rub == pytest.approx(187_583.51, abs=RUB)
    assert r.vehicles.car.cost_total_rub == pytest.approx(5_186.60, abs=RUB)
    assert r.recommendation.mode == "drone"


# ---------------------------------------------------------------------------
# §15.8 Контрольный сценарий: 101 (+ 102), drone-5, настоящее воздушное плечо base → pad-north
# ---------------------------------------------------------------------------


def test_plan_scenario_empty_return(reference: Reference) -> None:
    d = calc(plan_resolved(reference, return_cargo=None)).vehicles.drone
    assert d.vehicle_id == "drone-5" and d.status == "pass"
    assert d.cycles_count == 1
    assert d.last_forward_delivery_s == pytest.approx(1_800, abs=SEC)  # 09:30
    assert d.return_wait_s == 0
    assert d.cycles[0].site_departure_s == pytest.approx(1_800, abs=SEC)  # type: ignore[index]
    assert d.return_pickup_s is None and d.return_delivered_s is None  # пробы остаются на площадке
    assert d.return_deadline_met is None and d.return_late_s is None
    assert d.completed_s == pytest.approx(3_120, abs=SEC)  # 09:52
    assert d.cost_total_rub == pytest.approx(5_200, abs=RUB)
    assert d.downtime is not None and (d.downtime.duration_min, d.downtime.loss_rub) == (30, 300_000)
    assert d.deadline_met is True and d.forward_late_s == 0
    assert phase_kinds(d) == ["prep", "outbound", "unload", "inbound", "service"]
    assert "empty_return" in codes(d)


def test_plan_scenario_with_return_102(reference: Reference) -> None:
    d = calc(plan_resolved(reference, return_cargo=request_102())).vehicles.drone
    assert d.status == "pass" and d.cycles_count == 1
    cycle = d.cycles[0]  # type: ignore[index]
    assert d.last_forward_delivery_s == pytest.approx(1_800, abs=SEC)  # датчик передан 09:30
    assert d.return_wait_s == pytest.approx(600, abs=SEC)  # 09:30–09:40
    wait = next(p for p in cycle.phases if p.kind == "wait_return")
    assert (wait.start_s, wait.end_s) == (pytest.approx(1_800, abs=SEC), pytest.approx(2_400, abs=SEC))
    assert d.return_pickup_s == pytest.approx(2_400, abs=SEC)  # погрузка 09:40–09:43
    assert cycle.site_departure_s == pytest.approx(2_580, abs=SEC)  # 09:43
    assert d.return_delivered_s == pytest.approx(3_780, abs=SEC)  # 10:03
    assert d.completed_s == pytest.approx(3_900, abs=SEC)  # 10:05
    assert d.cost_total_rub == pytest.approx(6_500, abs=RUB)
    assert d.downtime is not None and (d.downtime.duration_min, d.downtime.loss_rub) == (30, 300_000)
    assert d.deadline_met is True and d.return_deadline_met is True and d.return_late_s == 0
    assert (cycle.forward_units, cycle.forward_kg, cycle.return_units, cycle.return_kg) == (1, 4, 1, 2)
    assert phase_kinds(d) == [
        "prep", "outbound", "unload", "wait_return", "load", "inbound", "handover", "service",
    ]
    empty = calc(plan_resolved(reference, return_cargo=None)).vehicles.drone
    # разница «с грузом» − «порожний»: +1 300 ₽ и +13 мин занятости
    assert d.cost_total_rub - empty.cost_total_rub == pytest.approx(1_300, abs=RUB)  # type: ignore[operator]
    assert d.completed_s - empty.completed_s == pytest.approx(780, abs=SEC)  # type: ignore[operator]


def test_plan_scenario_ready_before_arrival(reference: Reference) -> None:
    """Готовность проб 09:20 → ожидание 0, погрузка с 09:30."""
    d = calc(plan_resolved(reference, return_cargo=request_102(ready_s=1_200))).vehicles.drone
    assert d.return_wait_s == 0
    assert "wait_return" not in phase_kinds(d)
    assert d.return_pickup_s == pytest.approx(1_800, abs=SEC)
    assert "return_wait" not in codes(d)


def test_plan_scenario_return_late(reference: Reference) -> None:
    """Срок № 102 10:00 → опоздание 3 мин."""
    d = calc(plan_resolved(reference, return_cargo=request_102(deadline_s=3_600))).vehicles.drone
    assert d.status == "pass"
    assert d.return_deadline_met is False
    assert d.return_late_s == pytest.approx(180, abs=SEC)
    late = next(f for f in d.findings if f.code == "return_deadline_missed")
    assert late.severity == "risk" and "3 мин" in late.message


def test_plan_scenario_indivisible_8kg_return(reference: Reference) -> None:
    """Обратные 8 кг неделимого груза при пределе 5 кг → с грузом fail; порожний доступен."""
    d = calc(plan_resolved(reference, return_cargo=request_102(weight_kg=8))).vehicles.drone
    assert d.status == "fail"
    f = next(f for f in d.findings if f.code == "overweight_return")
    assert f.severity == "fail"
    assert "8 кг" in f.message and "5 кг" in f.message
    assert d.cycles is None and d.cost_total_rub is None and d.downtime is None  # D12
    assert calc(plan_resolved(reference, return_cargo=None)).vehicles.drone.status == "pass"


def _three_places(**kwargs) -> CalculationResult:  # type: ignore[no-untyped-def]
    reference = kwargs.pop("reference")
    forward = leg(units=3, weight_kg=12, divisible=True, ready_s=0, deadline_s=2_700, request_id=101)
    return calc(plan_resolved(reference, forward=forward, return_cargo=request_102(ready_s=0), **kwargs))


def test_plan_scenario_three_places_three_cycles(reference: Reference) -> None:
    """Делимый груз 12 кг при пределе 5 кг и одна готовая проба → три цикла по 4 кг, проба только в первом."""
    d = _three_places(reference=reference).vehicles.drone
    assert d.status == "pass" and d.cycles_count == 3
    cycles = d.cycles or []
    assert [c.forward_units for c in cycles] == [1, 1, 1]
    assert [c.forward_kg for c in cycles] == [4, 4, 4]
    assert [c.return_units for c in cycles] == [1, 0, 0]
    assert [c.return_delivered_s is not None for c in cycles] == [True, False, False]
    assert sum("load" in [p.kind for p in c.phases] for c in cycles) == 1


def test_plan_scenario_base_charging_unknown(reference: Reference) -> None:
    """Зарядка на базе «неизвестно» при трёх циклах → «Недостаточно данных»."""
    d = _three_places(reference=reference, infrastructure={"charging_base": "unknown"}).vehicles.drone
    assert d.status == "insufficient_data"
    f = next(f for f in d.findings if f.code == "base_charging_unknown")
    assert f.severity == "insufficient" and "3 цикла" in f.message
    assert d.cycles is None and d.completed_s is None


# ---------------------------------------------------------------------------
# §5.1 Пограничные точки и погода «Неблагоприятная»
# ---------------------------------------------------------------------------


def test_pad_west_unknown_pad(reference: Reference) -> None:
    r = calc(make_resolved(reference, destination_id="pad-west", road=road_route("base", "pad-west", distance_m=18_100)))
    d = r.vehicles.drone
    assert d.status == "insufficient_data"
    assert "pad_unknown_destination" in codes(d)
    assert d.last_forward_delivery_s is None and d.cost_total_rub is None
    assert r.vehicles.car.status == "pass" and r.vehicles.helicopter.status == "pass"


def test_pad_far_range_and_unknown_charging(reference: Reference) -> None:
    r = calc(make_resolved(reference, destination_id="pad-far", road=road_route("base", "pad-far", distance_m=39_900)))
    d = r.vehicles.drone
    assert d.status == "insufficient_data"
    f = next(f for f in d.findings if f.code == "site_charging_unknown")
    assert f.message == "Туда-обратно 67,6 км при доступных 40,0 км; зарядка на площадке неизвестна"
    assert "comms_unknown" in codes(d) and "comms_gap" in codes(d)
    assert d.usable_range_m == pytest.approx(40_000)
    # зарядки на площадке нет → «Не проходит» с километрами
    no = calc(make_resolved(reference, destination_id="pad-far", infrastructure={"charging_site": "no"})).vehicles.drone
    assert no.status == "fail"
    assert "range_exceeded_roundtrip_no_charging" in codes(no)


def test_pad_taiga_site_charging_and_no_road(reference: Reference) -> None:
    road = road_route("base", "pad-taiga", status="snap_too_far", snap_destination_m=9_900, snap_origin_m=3)
    r = calc(make_resolved(reference, destination_id="pad-taiga", road=road))
    d, car = r.vehicles.drone, r.vehicles.car
    assert d.status == "pass"
    assert "site_charging_used" in codes(d) and "comms_gap" in codes(d)
    assert phase_kinds(d).count("site_charge") == 1
    charge = next(p for p in d.cycles[0].phases if p.kind == "site_charge")  # type: ignore[index]
    assert charge.end_s - charge.start_s == pytest.approx(40 * 60)
    assert car.status == "insufficient_data"
    assert codes(car) == ["road_snap_too_far"]
    assert car.findings[0].message.startswith("Маршрут по дорогам не найден")
    assert car.route_distance_m is None and car.last_forward_delivery_s is None
    assert d.vs_car is not None and d.vs_car.cost_diff_rub is None and d.vs_car.time_diff_s is None
    assert r.break_even.rate_rub_per_min is None
    assert r.recommendation.mode == "drone"


def test_adverse_weather(reference: Reference) -> None:
    r = calc(make_resolved(reference, weather="adverse"))
    d, car, heli = r.vehicles.drone, r.vehicles.car, r.vehicles.helicopter
    assert d.status == "fail"
    exceeded = [f for f in d.findings if f.code == "weather_limit_exceeded"]
    assert sorted(f.data["parameter"] for f in exceeded) == ["precipitation", "temperature_c", "visibility_m", "wind_ms"]
    wind = next(f for f in exceeded if f.data["parameter"] == "wind_ms")
    assert (wind.data["value"], wind.data["limit"]) == (16, 12)
    assert wind.message == "Ветер 16 м/с превышает предел 12 м/с"
    assert heli.status == "fail"
    heli_exceeded = {f.data["parameter"] for f in heli.findings if f.code == "weather_limit_exceeded"}
    assert heli_exceeded == {"visibility_m", "precipitation"}
    heli_near = {f.data["parameter"] for f in heli.findings if f.code == "weather_near_limit"}
    assert heli_near == {"wind_ms", "temperature_c"}
    # автомобиль проходит, но медленнее (коэффициент ×0,6)
    assert car.status == "pass"
    assert car.effective_speed_kmh == pytest.approx(18)
    favorable_car = calc(make_resolved(reference)).vehicles.car
    assert car.last_forward_delivery_s > favorable_car.last_forward_delivery_s  # type: ignore[operator]
    assert r.recommendation.mode == "car"
    assert r.break_even.rate_rub_per_min is None
    assert r.break_even.note == "Порог не считается: дрон не проходит проверку модели"


def test_drone_50_cautious_missing_precipitation_limit(reference: Reference) -> None:
    d = calc(make_resolved(reference, drone_id="drone-50", weather="cautious")).vehicles.drone
    assert d.status == "insufficient_data"
    f = next(f for f in d.findings if f.code == "weather_limit_missing")
    assert f.data["parameter"] == "precipitation" and f.severity == "insufficient"


def test_null_tariff_gives_null_cost_with_known_time(reference: Reference) -> None:
    resolved = make_resolved(
        reference, vehicle_updates={"drone": {"tariffs": {"fixed_rub": 2800, "per_km_rub": None, "per_hour_rub": 1500}}}
    )
    r = calc(resolved)
    d = r.vehicles.drone
    assert d.status == "pass"
    assert d.last_forward_delivery_s is not None and d.completed_s is not None
    assert d.cost_total_rub is None and d.cost_per_unit_rub is None and d.total_with_downtime_rub is None
    assert all(c.cost_rub is None for c in d.cycles or [])
    assert d.downtime is not None and d.downtime.loss_rub == 280_000  # простой считается и без тарифа
    tariff = next(f for f in d.findings if f.code == "tariff_missing")
    assert tariff.severity == "info" and tariff.data["tariff"] == "per_km_rub"
    assert d.vs_car is not None and d.vs_car.cost_diff_rub is None and d.vs_car.time_diff_s is not None
    assert r.recommendation.mode == "car"  # дрон без итога не участвует
    assert r.break_even.rate_rub_per_min is None


def test_not_passing_vehicle_has_no_metrics(reference: Reference) -> None:
    """D12: при fail/insufficient — время, стоимость, простой и сравнение — null."""
    r = calc(make_resolved(reference, forward=leg(units=1, weight_kg=40, divisible=False, deadline_s=7200)))
    d = r.vehicles.drone
    assert d.status == "fail" and codes(d)[0] == "overweight_forward"
    for field in (
        "cycles_count", "cycles", "first_forward_delivery_s", "last_forward_delivery_s", "return_pickup_s",
        "return_wait_s", "return_delivered_s", "returned_to_base_s", "completed_s", "cost_total_rub",
        "cost_per_unit_rub", "load_factor_forward", "load_factor_return", "deadline_met", "forward_late_s",
        "return_deadline_met", "return_late_s", "downtime", "total_with_downtime_rub", "vs_car",
    ):
        assert getattr(d, field) is None, field
    assert d.route_distance_m is not None and d.effective_speed_kmh == 60
    assert r.vehicles.car.status == "pass"


def test_assumptions_and_determinism(reference: Reference) -> None:
    resolved = make_resolved(reference)
    a, b = calc(resolved), calc(resolved)
    assert a == b
    text = " ".join(a.assumptions)
    assert "при первой возможности" in text
    assert "последовательно" in text
    assert "равных по массе частей" in text
    assert "с момента планирования" in text
    # без явного момента — текущее время UTC
    assert engine.calculate(resolved).calculated_at.tzinfo is not None


# ---------------------------------------------------------------------------
# Маршрут дрона: напрямую через зону без связи или в обход
# ---------------------------------------------------------------------------


def test_drone_detour_avoids_comms_gap(reference: Reference) -> None:
    direct = calc(make_resolved(reference))
    around = calc(make_resolved(reference, drone_route="detour"))
    detour = around.resolved.air_route.detour
    assert detour is not None
    assert "comms_gap" in codes(direct.vehicles.drone)
    assert "comms_gap" not in codes(around.vehicles.drone)
    assert around.resolved.scenario.infrastructure.connectivity == "full"
    # дрон летит дольше по обходу, вертолёт — по прямой
    assert around.vehicles.drone.route_distance_m == pytest.approx(detour.distance_m)
    assert direct.vehicles.drone.route_distance_m == pytest.approx(direct.resolved.air_route.distance_m)
    assert around.vehicles.helicopter.route_distance_m == direct.vehicles.helicopter.route_distance_m


def test_drone_detour_falls_back_to_direct_without_zones(reference: Reference) -> None:
    r = make_resolved(reference, destination_id="pad-east", drone_route="detour")
    assert r.air_route.detour is None
    assert r.drone_air_route is r.air_route
