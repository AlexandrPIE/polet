"""Контракт моделей: проверки входов и разбор ошибок."""

import copy
from typing import Any

from pydantic import ValidationError
import pytest

from app.api.errors import validation_error_from_pydantic
from app.domain.models import CalcInputs, Clock, Downtime, OrderDraft, PlanSelection, Provenance, Reference


def demo_inputs(reference: Reference) -> dict[str, Any]:
    weather = next(w for w in reference.weather_presets if w.id == "favorable").weather
    return {
        "origin_id": "base",
        "destination_id": "pad-north",
        "forward": {"name": "Датчики и комплектующие", "units": 2, "weight_kg": 6, "divisible": True, "ready_after_min": 0},
        "return_cargo": {"name": "Проба нефти", "units": 1, "weight_kg": 3, "ready_after_min": 40, "divisible": False},
        "deadline_h": 2,
        "drone_id": "drone-30",
        "weather": weather.model_dump(mode="json"),
        "infrastructure": {
            "pad_origin": "yes",
            "pad_destination": "yes",
            "charging_base": "yes",
            "charging_site": "no",
            "connectivity": "partial",
        },
        "vehicle_overrides": {"drone": None, "car": None, "helicopter": None},
        "downtime_applies": True,
        "downtime_rate_rub_per_min": 10000,
        "drone_route": "direct",
    }


def _paths(exc: ValidationError) -> dict[str, str]:
    return {f.path: f.message for f in validation_error_from_pydantic(exc).fields}


def test_demo_inputs_valid_and_roundtrip(reference: Reference) -> None:
    inputs = CalcInputs.model_validate(demo_inputs(reference))
    again = CalcInputs.model_validate_json(inputs.model_dump_json())
    assert again == inputs
    # Валидный CalcInputs — валидный черновик.
    assert OrderDraft.model_validate(inputs.model_dump(mode="json")).forward is not None


@pytest.mark.parametrize(
    ("patch", "path", "message"),
    [
        ({"forward": {"name": "x", "units": 0, "weight_kg": 6, "divisible": True, "ready_after_min": 0}}, "forward.units", "Количество — целое число не меньше 1"),
        ({"forward": {"name": "x", "units": 1.5, "weight_kg": 6, "divisible": True, "ready_after_min": 0}}, "forward.units", "Количество должно быть целым числом"),
        ({"forward": {"name": "x", "units": "2", "weight_kg": 6, "divisible": True, "ready_after_min": 0}}, "forward.units", "Количество должно быть целым числом"),
        ({"forward": {"name": "x", "units": 2, "weight_kg": 0, "divisible": True, "ready_after_min": 0}}, "forward.weight_kg", "Вес должен быть больше нуля"),
        ({"forward": {"name": "x", "units": 2, "weight_kg": -3, "divisible": True, "ready_after_min": 0}}, "forward.weight_kg", "Вес должен быть больше нуля"),
        ({"forward": {"name": " ", "units": 2, "weight_kg": 6, "divisible": True, "ready_after_min": 0}}, "forward.name", "Укажите название"),
        ({"forward": {"name": "x", "units": 2, "weight_kg": 6, "divisible": True, "ready_after_min": -1}}, "forward.ready_after_min", "Время готовности не может быть отрицательным"),
        ({"return_cargo": {"name": "x", "units": 1.5, "weight_kg": 3, "ready_after_min": 0, "divisible": False}}, "return_cargo.units", "Количество должно быть целым числом"),
        ({"downtime_applies": False}, "downtime_rate_rub_per_min", "Ставка простоя указывается только при простое производства; без простоя — пустое значение"),
        ({"deadline_h": 0}, "deadline_h", "Срок должен быть больше нуля"),
        ({"downtime_rate_rub_per_min": -1}, "downtime_rate_rub_per_min", "Ставка простоя не может быть отрицательной"),
        ({"destination_id": "base"}, "destination_id", "Пункты отправления и назначения должны различаться"),
        ({"surprise": 1}, "surprise", "Неизвестное поле"),
    ],
)
def test_invalid_inputs_have_russian_field_errors(reference: Reference, patch: dict[str, Any], path: str, message: str) -> None:
    data = demo_inputs(reference) | patch
    with pytest.raises(ValidationError) as exc:
        CalcInputs.model_validate(data)
    assert _paths(exc.value).get(path) == message


def test_missing_fields_and_explicit_nulls(reference: Reference) -> None:
    data = demo_inputs(reference)
    del data["return_cargo"]
    with pytest.raises(ValidationError) as exc:
        CalcInputs.model_validate(data)
    assert _paths(exc.value) == {"return_cargo": "Обязательное поле"}
    data["return_cargo"] = None
    assert CalcInputs.model_validate(data).return_cargo is None


def test_tariff_override_distinguishes_null_from_reference(reference: Reference) -> None:
    data = demo_inputs(reference)
    data["vehicle_overrides"]["drone"] = {"speed_kmh": None, "tariffs": {"fixed_rub": 2800, "per_km_rub": None, "per_hour_rub": 1500}}
    inputs = CalcInputs.model_validate(data)
    assert inputs.vehicle_overrides.drone is not None
    assert inputs.vehicle_overrides.drone.tariffs is not None
    assert inputs.vehicle_overrides.drone.tariffs.per_km_rub is None
    assert inputs.vehicle_overrides.car is None


def test_non_finite_rejected(reference: Reference) -> None:
    data = demo_inputs(reference)
    data["forward"]["weight_kg"] = float("inf")
    with pytest.raises(ValidationError):
        CalcInputs.model_validate(data)


def test_empty_draft_is_valid() -> None:
    assert OrderDraft.model_validate({}).origin_id is None


def test_provenance_optional_keys_become_null() -> None:
    p = Provenance.model_validate({"kind": "user_input"})
    assert p.model_dump() == {"kind": "user_input", "source_id": None, "note": None, "as_of": None}


def test_downtime_flags(reference: Reference) -> None:
    data = demo_inputs(reference)
    data["downtime_rate_rub_per_min"] = None
    assert CalcInputs.model_validate(data).downtime_rate_rub_per_min is None  # ставка неизвестна
    data["downtime_applies"] = False
    inputs = CalcInputs.model_validate(data)
    assert inputs.downtime_applies is False and inputs.downtime_rate_rub_per_min is None
    data["downtime_rate_rub_per_min"] = 0
    with pytest.raises(ValidationError):
        CalcInputs.model_validate(data)
    data["downtime_applies"] = True
    assert CalcInputs.model_validate(data).downtime_rate_rub_per_min == 0  # заданный ноль


def test_scenario_params_from_calc_inputs(reference: Reference) -> None:
    inputs = CalcInputs.model_validate(demo_inputs(reference))
    params = inputs.scenario_params()
    assert params.drone_id == "drone-30"
    assert params.infrastructure == inputs.infrastructure


def test_downtime_model_consistency() -> None:
    assert Downtime(applies=False, duration_min=30, rate_rub_per_min=None, loss_rub=0).loss_rub == 0
    assert Downtime(applies=True, duration_min=30, rate_rub_per_min=None, loss_rub=None).loss_rub is None
    with pytest.raises(ValidationError):
        Downtime(applies=False, duration_min=30, rate_rub_per_min=10_000, loss_rub=0)
    with pytest.raises(ValidationError):
        Downtime(applies=False, duration_min=30, rate_rub_per_min=None, loss_rub=None)


def test_scenario_datetime_requires_offset_and_normalizes() -> None:
    clock = Clock.model_validate({"now_at": "2026-12-05T00:00:00Z", "utc_offset_min": 540, "fixed": True, "label": "x"})
    assert clock.model_dump(mode="json")["now_at"] == "2026-12-05T09:00:00+09:00"
    with pytest.raises(ValidationError) as exc:
        Clock.model_validate({"now_at": "2026-12-05T09:00:00", "utc_offset_min": 540, "fixed": True, "label": "x"})
    assert _paths(exc.value) == {"now_at": "Укажите время со смещением часового пояса, например 2026-12-05T09:00:00+09:00"}


def test_return_choice_discriminated(reference: Reference) -> None:
    inputs = CalcInputs.model_validate(demo_inputs(reference))
    base = {"forward": {"id": 101, "version": 1}, "mode": "drone", "start_at": None,
            "scenario": inputs.scenario_params().model_dump(mode="json")}
    assert PlanSelection.model_validate(base | {"return_choice": {"kind": "empty"}}).return_choice.kind == "empty"
    sel = PlanSelection.model_validate(base | {"return_choice": {"kind": "request", "id": 102, "version": 1}})
    assert sel.return_choice.kind == "request"
    with pytest.raises(ValidationError) as exc:
        PlanSelection.model_validate(base | {"return_choice": {"kind": "manual", "request": {
            "cargo": {"name": "Проба", "kind": "sample", "units": 1, "weight_kg": 8, "divisible": False},
            "ready_at": "2026-12-05T09:40:00+09:00", "deadline_at": "2026-12-05T09:30:00+09:00",
            "priority": "routine", "causes_downtime": False, "downtime_rate_rub_per_min": None}}})
    assert _paths(exc.value) == {"return_choice.manual.request.deadline_at": "Срок должен быть позже готовности"}


def test_snapshots_saved_before_new_fields_still_read(reference: Reference) -> None:
    """Снимки расчётов и планов, записанные до ``Phase.duration_s`` и ``VsCar.total_diff_rub``, читаются,
    а поля восстанавливаются из того, что в снимке уже есть."""
    from app.domain import engine
    from app.domain.models import CalculationResult, Phase
    from tests.engine_factories import make_resolved

    fresh = engine.calculate(make_resolved(reference)).model_dump(mode="json")
    old = copy.deepcopy(fresh)
    for mode in ("drone", "car", "helicopter"):
        v = old["vehicles"][mode]
        for cycle in v["cycles"] or []:
            for phase in cycle["phases"]:
                del phase["duration_s"]
        if v["vs_car"] is not None:
            del v["vs_car"]["total_diff_rub"]
    restored = CalculationResult.model_validate(old)
    assert restored.model_dump(mode="json") == fresh
    assert CalculationResult.model_validate(fresh).model_dump(mode="json") == fresh  # новое поле — не «лишнее»
    # Длительность всегда выводится из границ, переданное значение не принимается на веру.
    assert Phase.model_validate({"kind": "prep", "start_s": 60, "end_s": 360, "duration_s": 5}).duration_s == 300
    assert Phase(kind="unload", start_s=0, end_s=120).duration_s == 120
