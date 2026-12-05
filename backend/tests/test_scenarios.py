"""Сценарии расчёта: осторожный из базового и различия входов (ARCHITECTURE §9)."""

import pytest

from app.domain import engine, scenarios
from app.domain.models import CalcInputs, CalculationResult, OrderDraft, Reference
from tests.engine_factories import make_resolved, weather_preset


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


# ---------------------------------------------------------------------------
# Разности итогов дрона (diff_results)
# ---------------------------------------------------------------------------


def _calc(reference: Reference, weather: str) -> CalculationResult:
    return engine.calculate(make_resolved(reference, weather=weather))


def test_diff_results_demo_base_vs_cautious(reference: Reference) -> None:
    base, cautious = _calc(reference, "favorable"), _calc(reference, "cautious")
    diff = scenarios.diff_results(base, cautious, a_matches_inputs=True, b_matches_inputs=True)
    a, b = base.vehicles.drone, cautious.vehicles.drone
    assert (diff.a_status, diff.b_status, diff.status_differs) == ("pass", "pass", False)
    assert diff.a_result_matches_inputs and diff.b_result_matches_inputs
    pairs = [
        (diff.last_forward_delivery.a_s, diff.last_forward_delivery.b_s, diff.last_forward_delivery.delta_s,
         a.last_forward_delivery_s, b.last_forward_delivery_s),
        (diff.returned_to_base.a_s, diff.returned_to_base.b_s, diff.returned_to_base.delta_s,
         a.returned_to_base_s, b.returned_to_base_s),
        (diff.return_delivered.a_s, diff.return_delivered.b_s, diff.return_delivered.delta_s,
         a.return_delivered_s, b.return_delivered_s),
        (diff.cost_total.a_rub, diff.cost_total.b_rub, diff.cost_total.delta_rub, a.cost_total_rub, b.cost_total_rub),
        (diff.total_with_downtime.a_rub, diff.total_with_downtime.b_rub, diff.total_with_downtime.delta_rub,
         a.total_with_downtime_rub, b.total_with_downtime_rub),
    ]
    for got_a, got_b, delta, want_a, want_b in pairs:
        assert want_a is not None and want_b is not None
        assert (got_a, got_b) == (want_a, want_b)
        assert delta == pytest.approx(want_b - want_a)
    assert a.downtime is not None and b.downtime is not None
    assert diff.downtime_loss.delta_rub == b.downtime.loss_rub - a.downtime.loss_rub  # type: ignore[operator]
    # Осторожная погода: дрон медленнее и дороже — разности положительные.
    assert diff.cost_total.delta_rub is not None and diff.cost_total.delta_rub > 0
    assert diff.last_forward_delivery.delta_s is not None and diff.last_forward_delivery.delta_s > 0


def test_diff_results_scenario_without_result(reference: Reference) -> None:
    base = _calc(reference, "favorable")
    diff = scenarios.diff_results(base, None, a_matches_inputs=True, b_matches_inputs=True)
    assert (diff.a_status, diff.b_status, diff.status_differs) == ("pass", None, True)
    assert diff.b_result_matches_inputs is False  # результата нет — соответствовать нечему
    assert diff.cost_total.a_rub == base.vehicles.drone.cost_total_rub
    for metric in (diff.cost_total, diff.downtime_loss, diff.total_with_downtime):
        assert (metric.b_rub, metric.delta_rub) == (None, None)
    for seconds in (diff.last_forward_delivery, diff.returned_to_base, diff.return_delivered):
        assert (seconds.b_s, seconds.delta_s) == (None, None)


def test_diff_results_drone_fails_in_one_scenario(reference: Reference) -> None:
    base, adverse = _calc(reference, "favorable"), _calc(reference, "adverse")
    assert adverse.vehicles.drone.status == "fail"
    diff = scenarios.diff_results(base, adverse, a_matches_inputs=True, b_matches_inputs=False)
    assert (diff.a_status, diff.b_status, diff.status_differs) == ("pass", "fail", True)
    assert (diff.a_result_matches_inputs, diff.b_result_matches_inputs) == (True, False)
    assert diff.total_with_downtime.a_rub is not None
    assert (diff.total_with_downtime.b_rub, diff.total_with_downtime.delta_rub) == (None, None)  # D12: не ноль
    assert (diff.last_forward_delivery.b_s, diff.last_forward_delivery.delta_s) == (None, None)


def test_diff_results_identical_scenarios_are_zero_not_null(reference: Reference) -> None:
    base = _calc(reference, "favorable")
    diff = scenarios.diff_results(base, base, a_matches_inputs=True, b_matches_inputs=True)
    assert diff.status_differs is False
    deltas = [diff.last_forward_delivery.delta_s, diff.returned_to_base.delta_s, diff.return_delivered.delta_s,
              diff.cost_total.delta_rub, diff.downtime_loss.delta_rub, diff.total_with_downtime.delta_rub]
    assert deltas == [0, 0, 0, 0, 0, 0]
    assert all(d is not None for d in deltas)
