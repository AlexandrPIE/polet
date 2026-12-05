"""Сценарии расчёта: осторожный из базового и различия входов (ARCHITECTURE §9)."""

import pytest

from app.domain import scenarios
from app.domain.models import CalcInputs, OrderDraft, Reference
from tests.engine_factories import weather_preset


def demo_inputs(reference: Reference) -> CalcInputs:
    """Демо-расчёт §5.5 в форме ``CalcInputs``."""
    return CalcInputs.model_validate({
        "origin_id": "base",
        "destination_id": "pad-north",
        "forward": {"name": "Датчики и комплектующие", "units": 2, "weight_kg": 6, "divisible": True,
                    "ready_after_min": 0},
        "return_cargo": {"name": "Проба нефти", "units": 1, "weight_kg": 3, "ready_after_min": 40,
                         "divisible": False},
        "deadline_h": 2,
        "drone_id": "drone-30",
        "weather": weather_preset(reference, "favorable").model_dump(),
        "infrastructure": {"pad_origin": "yes", "pad_destination": "yes", "charging_base": "yes",
                           "charging_site": "no", "connectivity": "partial"},
        "vehicle_overrides": {"drone": None, "car": None, "helicopter": None},
        "downtime_applies": True,
        "downtime_rate_rub_per_min": 10_000,
    })


def test_cautious_weather_from_reference(reference: Reference) -> None:
    w = scenarios.cautious_weather(reference.weather_presets)
    assert w.preset == "cautious" and w.wind_ms == 9
    with pytest.raises(ValueError):
        scenarios.cautious_weather([p for p in reference.weather_presets if p.id != "cautious"])


def test_make_cautious_changes_only_weather(reference: Reference) -> None:
    base = demo_inputs(reference)
    cautious = scenarios.make_cautious(base, scenarios.cautious_weather(reference.weather_presets))
    assert isinstance(cautious, CalcInputs)
    assert cautious.weather.preset == "cautious"
    assert base.weather.preset == "favorable"  # базовый не изменён
    assert cautious.model_dump(exclude={"weather"}) == base.model_dump(exclude={"weather"})
    assert cautious.forward is not base.forward  # копия, а не общий объект
    CalcInputs.model_validate(cautious.model_dump())


def test_make_cautious_from_draft(reference: Reference) -> None:
    draft = OrderDraft(origin_id="base")
    cautious = scenarios.make_cautious(draft, scenarios.cautious_weather(reference.weather_presets))
    assert isinstance(cautious, OrderDraft)
    assert cautious.origin_id == "base" and cautious.weather is not None and cautious.weather.preset == "cautious"


def test_make_cautious_rejects_other_preset(reference: Reference) -> None:
    with pytest.raises(ValueError):
        scenarios.make_cautious(demo_inputs(reference), weather_preset(reference, "adverse"))


def test_diff_identical_is_empty(reference: Reference) -> None:
    assert scenarios.diff_inputs(demo_inputs(reference), demo_inputs(reference)) == []


def test_diff_base_vs_cautious(reference: Reference) -> None:
    base = demo_inputs(reference)
    cautious = scenarios.make_cautious(base, scenarios.cautious_weather(reference.weather_presets))
    diff = scenarios.diff_inputs(base, cautious)
    paths = [d.path for d in diff]
    assert paths == [
        "weather.preset", "weather.temperature_c", "weather.wind_ms", "weather.precipitation",
        "weather.visibility_m", "weather.factors.drone_speed", "weather.factors.drone_range",
        "weather.factors.car_speed", "weather.factors.helicopter_speed",
    ]
    wind = next(d for d in diff if d.path == "weather.wind_ms")
    assert (wind.a, wind.b) == (4, 9)


def test_diff_editable_fields(reference: Reference) -> None:
    a = demo_inputs(reference)
    b = a.model_copy(deep=True)
    b.forward.weight_kg = 12
    assert b.return_cargo is not None
    b.return_cargo.ready_after_min = 60
    b.infrastructure.charging_site = "yes"
    diff = {d.path: (d.a, d.b) for d in scenarios.diff_inputs(a, b)}
    assert diff == {
        "forward.weight_kg": (6, 12),
        "return_cargo.ready_after_min": (40, 60),
        "infrastructure.charging_site": ("no", "yes"),
    }


def test_diff_object_vs_null_is_one_path(reference: Reference) -> None:
    a = demo_inputs(reference)
    b = a.model_copy(update={"return_cargo": None})
    diff = scenarios.diff_inputs(a, b)
    assert [d.path for d in diff] == ["return_cargo"]
    assert diff[0].b is None and diff[0].a["weight_kg"] == 3
    c = a.model_copy(
        update={"vehicle_overrides": a.vehicle_overrides.model_copy(
            update={"drone": {"speed_kmh": 50, "tariffs": None}}
        )}
    )
    assert [d.path for d in scenarios.diff_inputs(a, c)] == ["vehicle_overrides.drone"]


def test_diff_numbers_by_value_and_drafts(reference: Reference) -> None:
    a = demo_inputs(reference)
    b = a.model_copy(update={"deadline_h": 2.0, "downtime_rate_rub_per_min": 10_000.0})
    assert scenarios.diff_inputs(a, b) == []
    draft = OrderDraft(origin_id="base", destination_id="pad-east")
    diff = scenarios.diff_inputs(OrderDraft(origin_id="base"), draft)
    assert [(d.path, d.a, d.b) for d in diff] == [("destination_id", None, "pad-east")]
