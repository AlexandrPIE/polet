"""Проверки ядра (ARCHITECTURE §7.2–7.3, §14 «test_checks.py»)."""

from datetime import UTC, datetime
import re

import pytest

from app.domain import checks, engine
from app.domain.models import Finding, Reference, Tariffs, Weather, WeatherLimits
from tests.engine_factories import leg, make_resolved, road_route, weather_preset

AT = datetime(2026, 12, 5, tzinfo=UTC)


def codes(findings: list[Finding]) -> list[str]:
    return [f.code for f in findings]


def weather(reference: Reference, **kw: object) -> Weather:
    return weather_preset(reference, "favorable").model_copy(update=kw)


LIMITS = WeatherLimits(wind_max_ms=12, temp_min_c=-30, visibility_min_m=1500, precipitation_max="light")


# ---------------------------------------------------------------------------
# Груз (§7.2)
# ---------------------------------------------------------------------------


def test_cargo_fits_in_one_trip() -> None:
    """Количество мест в расчёте не участвует: груз в пределе — один рейс целиком."""
    plan = checks.check_cargo(leg(units=2, weight_kg=6), None, 30)
    assert plan.ok and plan.cycles == 1 and plan.findings == []
    assert plan.forward is not None and (plan.forward.units, plan.forward.per_trip, plan.forward.trips) == (1, 1, 1)
    assert plan.forward.unit_kg == 6
    assert plan.has_return is False and plan.ret is None


def test_divisible_heavy_cargo_split_by_weight() -> None:
    """Делимый груз тяжелее предела: наименьшее число равных частей не тяжелее предела, часть — рейс."""
    plan = checks.check_cargo(leg(units=1, weight_kg=80, divisible=True), None, 30)
    assert plan.ok and plan.cycles == 3 and plan.findings == []
    assert plan.forward is not None
    assert (plan.forward.units, plan.forward.per_trip, plan.forward.trips) == (3, 1, 3)
    assert plan.forward.unit_kg == pytest.approx(80 / 3)
    assert [plan.forward.units_in_trip(i) for i in range(4)] == [1, 1, 1, 0]


def test_places_do_not_change_split() -> None:
    """Те же 70 кг: 7 мест или одно — одинаково, 3 рейса по 23,33 кг."""
    a = checks.check_cargo(leg(units=7, weight_kg=70, divisible=True), None, 30)
    b = checks.check_cargo(leg(units=1, weight_kg=70, divisible=True), None, 30)
    assert a.forward == b.forward and a.cycles == b.cycles == 3


def test_indivisible_overweight() -> None:
    plan = checks.check_cargo(leg(units=4, weight_kg=40, divisible=False), None, 30)
    assert codes(plan.findings) == ["overweight_forward"]
    assert "40 кг" in plan.findings[0].message and "мест" not in plan.findings[0].message


def test_exact_payload_is_allowed() -> None:
    """Предел ровно на границе: 5 кг при пределе 5 кг — один рейс; 2 кг при пределе 1 кг — ровно 2 части."""
    assert checks.check_cargo(leg(units=1, weight_kg=5, divisible=False), None, 5).cycles == 1
    plan = checks.check_cargo(leg(units=6, weight_kg=2, divisible=True), None, 1)
    assert plan.forward is not None and plan.forward.trips == 2 and plan.forward.unit_kg == 1
    third = checks.check_cargo(leg(units=1, weight_kg=1.5, divisible=True), None, 0.5)
    assert third.forward is not None and third.forward.trips == 3


def test_return_cargo_rules() -> None:
    fwd = leg(units=1, weight_kg=4)
    assert codes(checks.check_cargo(fwd, leg(units=1, weight_kg=8, divisible=False), 5).findings) == [
        "overweight_return"
    ]
    plan = checks.check_cargo(fwd, leg(units=1, weight_kg=12, divisible=True), 5)
    assert plan.ret is not None and (plan.ret.per_trip, plan.ret.trips) == (1, 3)
    assert plan.cycles == 3
    # оба направления не проходят — обе причины
    both = checks.check_cargo(leg(weight_kg=9, divisible=False), leg(weight_kg=8, divisible=False), 5)
    assert codes(both.findings) == ["overweight_forward", "overweight_return"]
    assert both.cycles is None


def test_return_message_matches_spec_example() -> None:
    f = checks.check_cargo(leg(units=1, weight_kg=4), leg(units=1, weight_kg=8, divisible=False), 5).findings[0]
    assert f.message == "Обратный груз 8 кг делить нельзя, а предел за рейс — 5 кг"


# ---------------------------------------------------------------------------
# Площадки — все три значения Tri для обеих сторон
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "severity", "code_prefix"),
    [("yes", None, None), ("no", "fail", "pad_unavailable"), ("unknown", "insufficient", "pad_unknown")],
)
@pytest.mark.parametrize("side", ["origin", "destination"])
def test_pads(reference: Reference, side: str, value: str, severity: str | None, code_prefix: str | None) -> None:
    base, north = reference.points[0], reference.points[1]
    found = checks.check_pads(
        value if side == "origin" else "yes",  # type: ignore[arg-type]
        value if side == "destination" else "yes",  # type: ignore[arg-type]
        base, north,
    )
    if severity is None:
        assert found == []
    else:
        assert codes(found) == [f"{code_prefix}_{side}"]
        assert found[0].severity == severity


# ---------------------------------------------------------------------------
# Дальность (дрон) — каждая строка таблицы
# ---------------------------------------------------------------------------


def _drone30(reference: Reference):  # type: ignore[no-untyped-def]
    return next(v for v in reference.vehicles if v.id == "drone-30")


def test_range_leg_exceeded(reference: Reference) -> None:
    r = checks.check_range(41_000, _drone30(reference), 1.0, "yes")
    assert r.usable_m == pytest.approx(40_000)
    assert codes(r.findings) == ["range_exceeded_leg"] and r.findings[0].severity == "fail"
    assert "41,0 км" in r.findings[0].message and "40,0 км" in r.findings[0].message


def test_range_roundtrip_fits(reference: Reference) -> None:
    for charging in ("yes", "no", "unknown"):
        r = checks.check_range(20_000, _drone30(reference), 1.0, charging)  # type: ignore[arg-type]
        assert r.findings == [] and r.site_charge_needed is False


@pytest.mark.parametrize(
    ("charging", "code", "severity", "needed"),
    [
        ("yes", "site_charging_used", "info", True),
        ("no", "range_exceeded_roundtrip_no_charging", "fail", False),
        ("unknown", "site_charging_unknown", "insufficient", False),
    ],
)
def test_range_needs_site_charging(reference: Reference, charging: str, code: str, severity: str, needed: bool) -> None:
    r = checks.check_range(30_000, _drone30(reference), 1.0, charging)  # type: ignore[arg-type]
    assert codes(r.findings) == [code]
    assert r.findings[0].severity == severity
    assert r.site_charge_needed is needed
    assert "Туда-обратно 60,0 км при доступных 40,0 км" in r.findings[0].message


def test_range_boundaries_and_weather_factor(reference: Reference) -> None:
    d30 = _drone30(reference)
    assert checks.check_range(40_000, d30, 1.0, "no").findings[0].code == "range_exceeded_roundtrip_no_charging"
    assert checks.check_range(20_000, d30, 1.0, "no").findings == []  # 2d == usable
    r = checks.check_range(20_000, d30, 0.7, "no")  # погода ×0,7 → 28 км
    assert r.usable_m == pytest.approx(28_000)
    assert codes(r.findings) == ["range_exceeded_roundtrip_no_charging"]


@pytest.mark.parametrize(
    ("cycles", "charging", "expected"),
    [
        (1, "no", []), (1, "unknown", []), (1, "yes", []),
        (2, "yes", []), (2, "no", ["base_charging_missing"]), (3, "unknown", ["base_charging_unknown"]),
    ],
)
def test_base_charging(cycles: int, charging: str, expected: list[str]) -> None:
    assert codes(checks.check_base_charging(cycles, charging)) == expected  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Погода
# ---------------------------------------------------------------------------


def _weather_codes(found: list[Finding]) -> dict[str, tuple[str, str]]:
    return {f.data["parameter"]: (f.code, f.severity) for f in found}


def test_weather_favorable_no_findings(reference: Reference) -> None:
    assert checks.check_weather(weather(reference), LIMITS, 0.8) == []


@pytest.mark.parametrize(
    ("update", "parameter", "code", "severity"),
    [
        ({"wind_ms": 12.5}, "wind_ms", "weather_limit_exceeded", "fail"),
        ({"wind_ms": 12}, "wind_ms", "weather_near_limit", "risk"),  # ровно на пределе — не превышение
        ({"wind_ms": 9.6}, "wind_ms", "weather_near_limit", "risk"),  # 0,8 × 12
        ({"temperature_c": -31}, "temperature_c", "weather_limit_exceeded", "fail"),
        ({"temperature_c": -30}, "temperature_c", "weather_near_limit", "risk"),
        ({"temperature_c": -26}, "temperature_c", "weather_near_limit", "risk"),  # ниже −25
        ({"visibility_m": 1400}, "visibility_m", "weather_limit_exceeded", "fail"),
        ({"visibility_m": 1500}, "visibility_m", "weather_near_limit", "risk"),
        ({"visibility_m": 1875}, "visibility_m", "weather_near_limit", "risk"),  # 1500 / 0,8
        ({"precipitation": "heavy"}, "precipitation", "weather_limit_exceeded", "fail"),
        ({"precipitation": "light"}, "precipitation", "weather_near_limit", "risk"),
    ],
)
def test_weather_rows(reference: Reference, update: dict, parameter: str, code: str, severity: str) -> None:
    found = checks.check_weather(weather(reference, **update), LIMITS, 0.8)
    assert _weather_codes(found) == {parameter: (code, severity)}
    f = found[0]
    assert f.data["value"] == update[parameter if parameter != "temperature_c" else "temperature_c"]
    assert f.data["limit"] is not None


@pytest.mark.parametrize(
    "update", [{"wind_ms": 9.5}, {"temperature_c": -25}, {"visibility_m": 1876}, {"precipitation": "none"}]
)
def test_weather_just_outside_near_band(reference: Reference, update: dict) -> None:
    assert checks.check_weather(weather(reference, **update), LIMITS, 0.8) == []


def test_weather_null_limits(reference: Reference) -> None:
    none_limits = WeatherLimits(wind_max_ms=None, temp_min_c=None, visibility_min_m=None, precipitation_max=None)
    found = checks.check_weather(weather(reference), none_limits, 0.8)
    # без осадков предел по осадкам не значим; остальные значимы всегда
    assert _weather_codes(found) == {
        p: ("weather_limit_missing", "insufficient") for p in ("wind_ms", "temperature_c", "visibility_m")
    }
    with_rain = checks.check_weather(weather(reference, precipitation="light"), none_limits, 0.8)
    assert "precipitation" in _weather_codes(with_rain)


def test_weather_not_checked_without_limits(reference: Reference) -> None:
    assert checks.check_weather(weather_preset(reference, "adverse"), None, 0.8) == []


def test_weather_messages_have_numbers(reference: Reference) -> None:
    found = checks.check_weather(weather_preset(reference, "adverse"), LIMITS, 0.8)
    messages = {f.data["parameter"]: f.message for f in found}
    assert messages["wind_ms"] == "Ветер 16 м/с превышает предел 12 м/с"
    assert messages["temperature_c"] == "Температура −38 °C ниже предела −30 °C"
    assert messages["visibility_m"] == "Видимость 800 м ниже предела 1 500 м"
    assert messages["precipitation"] == "Осадки «сильные» сильнее допустимых «слабые»"


# ---------------------------------------------------------------------------
# Тарифы, дорожный маршрут, связь, статус
# ---------------------------------------------------------------------------


def test_tariffs() -> None:
    assert checks.check_tariffs(Tariffs(fixed_rub=0, per_km_rub=0, per_hour_rub=0)) == []
    found = checks.check_tariffs(Tariffs(fixed_rub=None, per_km_rub=1, per_hour_rub=None))
    assert [f.data["tariff"] for f in found] == ["fixed_rub", "per_hour_rub"]
    assert all(f.code == "tariff_missing" and f.severity == "info" for f in found)


@pytest.mark.parametrize(
    ("status", "code"),
    [("not_found", "road_route_not_found"), ("snap_too_far", "road_snap_too_far"),
     ("unavailable", "road_route_unavailable")],
)
def test_road_route_missing(status: str, code: str) -> None:
    found = checks.check_road_route(road_route("base", "pad-taiga", status=status, snap_destination_m=9_900))  # type: ignore[arg-type]
    assert codes(found) == [code]
    assert found[0].severity == "insufficient"
    assert found[0].message.startswith("Маршрут по дорогам не найден")


def test_road_route_ok() -> None:
    assert checks.check_road_route(road_route("base", "pad-north")) == []


def test_comms(reference: Reference) -> None:
    north = make_resolved(reference).air_route
    found = checks.check_comms(north, "partial")
    assert codes(found) == ["comms_gap"]
    assert found[0].data["segments"][0]["zone_id"] == "zone-1"
    assert "45,7–77,0 % пути" in found[0].message
    assert codes(checks.check_comms(north, "unknown")) == ["comms_gap", "comms_unknown"]
    west = make_resolved(reference, destination_id="pad-west").air_route
    assert checks.check_comms(west, "full") == []
    assert codes(checks.check_comms(west, "partial")) == ["comms_gap"]
    assert codes(checks.check_comms(west, "unknown")) == ["comms_unknown"]


def test_status_of() -> None:
    def f(sev: str) -> Finding:
        return Finding(code="comms_gap", severity=sev, message="", data={})  # type: ignore[arg-type]

    assert checks.status_of([]) == "pass"
    assert checks.status_of([f("risk"), f("info")]) == "pass"
    assert checks.status_of([f("insufficient"), f("risk")]) == "insufficient_data"
    assert checks.status_of([f("insufficient"), f("fail")]) == "fail"


# ---------------------------------------------------------------------------
# Через ядро: все проверки собираются, сообщения по-русски с числами
# ---------------------------------------------------------------------------


def test_all_findings_are_collected(reference: Reference) -> None:
    """Перегруз + неизвестная площадка + неблагоприятная погода — все причины в одном списке."""
    r = engine.calculate(
        make_resolved(
            reference, destination_id="pad-west", weather="adverse",
            forward=leg(units=1, weight_kg=40, divisible=False),
        ),
        calculated_at=AT,
    )
    d = r.vehicles.drone
    got = codes(d.findings)
    assert d.status == "fail"
    assert "overweight_forward" in got and "pad_unknown_destination" in got
    assert got.count("weather_limit_exceeded") == 4


def test_insufficient_only_when_no_fail(reference: Reference) -> None:
    r = engine.calculate(make_resolved(reference, destination_id="pad-west"), calculated_at=AT)
    assert r.vehicles.drone.status == "insufficient_data"


def test_messages_are_russian_with_numbers(reference: Reference) -> None:
    r = engine.calculate(
        make_resolved(reference, destination_id="pad-far", weather="adverse",
                      forward=leg(units=1, weight_kg=40, divisible=False)),
        calculated_at=AT,
    )
    for v in (r.vehicles.drone, r.vehicles.helicopter):
        for f in v.findings:
            assert re.search("[а-яА-Я]", f.message), f.message
            categorical = f.data.get("parameter") == "precipitation"
            if f.severity in ("fail", "insufficient") and not categorical:
                assert re.search(r"\d", f.message), f.message


def test_checks_only_for_applicable_modes(reference: Reference) -> None:
    r = engine.calculate(make_resolved(reference, weather="adverse", infrastructure={"pad_destination": "no"}),
                         calculated_at=AT)
    car = codes(r.vehicles.car.findings)
    heli = codes(r.vehicles.helicopter.findings)
    assert not any(c.startswith(("pad_", "range_", "weather_", "comms_")) for c in car)
    assert not any(c.startswith(("pad_", "range_", "site_", "base_", "comms_")) for c in heli)
    assert "pad_unavailable_destination" in codes(r.vehicles.drone.findings)
