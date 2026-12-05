"""Набор модельных сценариев: воспроизводимость, состав записи, исходный набор команды не меняется."""

import hashlib
import json

from app.data.reference import load_reference
from app.domain import scenario_dataset
from app.domain.models import Weather
from app.services.scenario_data import DATASET_PATH, TEAM_COSTS_PATH, build_dataset, dump, load_dataset

TEAM_SHA256 = hashlib.sha256(TEAM_COSTS_PATH.read_bytes()).hexdigest()


def test_regeneration_reproduces_file() -> None:
    team_raw = json.loads(TEAM_COSTS_PATH.read_text(encoding="utf-8"))
    assert dump(build_dataset(load_reference(), team_raw)) == DATASET_PATH.read_text(encoding="utf-8")


def test_records_are_marked_synthetic_and_complete() -> None:
    ds = load_dataset()
    assert ds.info.records_count == len(ds.records) == 270
    assert {r.drone.id for r in ds.records} == {"drone-30", "drone-50", "drone-5"}
    assert {r.weather.preset for r in ds.records} == {"favorable", "cautious", "adverse"}
    assert len({r.id for r in ds.records}) == len(ds.records)
    for r in ds.records:
        assert r.synthetic is True and r.provenance.kind == "synthetic"
        assert r.conditions.formula_version == "1.1.0"
        if r.status == "pass":
            assert r.model_delivery_duration_s and r.model_cost_rub and r.model_usable_range_m
        else:
            assert r.model_cost_rub is None and r.model_delivery_duration_s is None and r.finding_codes
    assert any(r.status == "pass" for r in ds.records) and any(r.status == "fail" for r in ds.records)


def test_team_records_copied_without_new_fields() -> None:
    ds = load_dataset()
    raw = json.loads(TEAM_COSTS_PATH.read_text(encoding="utf-8"))["records"]
    for t in ds.team_records:
        number = int(t.id.split("#")[1])
        src = raw[number - 1]
        assert set(src) == {"transport_type", "distance_km", "cost_rub"}
        assert t.transport_type == src["transport_type"]
        assert abs(t.distance_m - src["distance_km"] * 1000) < 1e-6 and t.cost_rub == src["cost_rub"]
    assert hashlib.sha256(TEAM_COSTS_PATH.read_bytes()).hexdigest() == TEAM_SHA256


def _weather(preset: str) -> Weather:
    return next(w.weather for w in load_reference().weather_presets if w.id == preset)


def test_retrieve_nearest_and_flags() -> None:
    ds = load_dataset()
    r = scenario_dataset.retrieve(
        ds.records, ds.team_records, drone_id="drone-30", payload_kg=30, distance_m=11_200, weight_kg=6, weather=_weather("favorable")
    )
    assert len(r.records) == 5 and all(x.drone.id == "drone-30" for x in r.records)
    assert len(r.team_records) == 3 and r.count == 8
    assert not r.out_of_range
    assert r.averages.cost_rub is not None and r.averages.records_with_values_count >= 3

    far = scenario_dataset.retrieve(
        ds.records, ds.team_records, drone_id="drone-5", payload_kg=5, distance_m=150_000, weight_kg=2, weather=_weather("adverse")
    )
    assert far.out_of_range and far.few_matches and far.averages.cost_rub is None
    assert any("вне диапазона" in w for w in far.warnings)
