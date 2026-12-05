"""Справочники: значения §5 и проверка при загрузке."""

import json
from pathlib import Path
import shutil

import pytest

from app.data.reference import SEED_DIR, ReferenceDataError, load_reference, load_request_seeds
from app.domain.models import Provenance, Reference


def test_counts(reference: Reference) -> None:
    assert [p.id for p in reference.points] == [
        "base", "pad-north", "pad-east", "pad-south", "pad-west", "pad-far", "pad-taiga"
    ]
    assert [v.id for v in reference.vehicles] == ["drone-30", "drone-50", "drone-5", "pickup-4x4", "heli-mi8"]
    assert [v.id for v in reference.vehicles if v.mode == "drone"] == ["drone-30", "drone-50", "drone-5"]
    assert [w.id for w in reference.weather_presets] == ["favorable", "cautious", "adverse"]
    assert [z.id for z in reference.comm_zones] == ["zone-1", "zone-2"]
    assert len(reference.cargo_presets) == 5
    assert reference.formula_version == "1.1.0"


def test_points_infrastructure(reference: Reference) -> None:
    p = {x.id: x for x in reference.points}
    assert (p["base"].role, p["base"].has_lab, p["base"].pad, p["base"].charging) == ("base", True, "yes", "yes")
    assert (p["pad-north"].pad, p["pad-north"].charging) == ("yes", "no")
    assert (p["pad-east"].pad, p["pad-east"].charging) == ("yes", "yes")
    assert (p["pad-south"].pad, p["pad-south"].charging) == ("yes", "unknown")
    assert (p["pad-west"].pad, p["pad-west"].charging) == ("unknown", "no")
    assert (p["pad-far"].pad, p["pad-far"].charging, p["pad-far"].coverage_known) == ("yes", "unknown", False)
    assert (p["pad-taiga"].pad, p["pad-taiga"].charging) == ("yes", "yes")
    assert all(x.coverage_known for x in reference.points if x.id != "pad-far")


def test_vehicles_values(reference: Reference) -> None:
    v = {x.id: x for x in reference.vehicles}
    d30, d50, car, heli = v["drone-30"], v["drone-50"], v["pickup-4x4"], v["heli-mi8"]
    assert (d30.mode, d30.payload_kg, d30.speed_kmh, d30.range_km, d30.reserve_factor) == ("drone", 30, 60, 50, 0.8)
    assert (d30.prep_min, d30.unload_min, d30.load_min, d30.service_min, d30.site_charge_min) == (12, 4, 4, 10, 40)
    # handover_min равна прежней «разгрузке»: контрольный пример 7.8 не меняется.
    assert {k: x.handover_min for k, x in v.items()} == {
        "drone-30": 4, "drone-50": 5, "drone-5": 0, "pickup-4x4": 5, "heli-mi8": 10
    }
    assert d30.tariffs.model_dump() == {"fixed_rub": 2800, "per_km_rub": 160, "per_hour_rub": 1500}
    assert d30.weather_limits is not None and d30.weather_limits.precipitation_max == "light"
    assert (d50.payload_kg, d50.speed_kmh, d50.range_km, d50.site_charge_min) == (50, 70, 90, 60)
    assert d50.weather_limits is not None and d50.weather_limits.precipitation_max is None
    assert (car.mode, car.payload_kg, car.speed_kmh, car.range_km, car.weather_limits) == ("car", 800, 30, None, None)
    assert car.tariffs.model_dump() == {"fixed_rub": 1800, "per_km_rub": 55, "per_hour_rub": 1200}
    assert (heli.mode, heli.payload_kg, heli.speed_kmh, heli.prep_min, heli.service_min) == ("helicopter", 4000, 200, 45, 30)
    assert heli.tariffs.per_km_rub == 0  # заданный ноль, не отсутствие тарифа
    assert heli.weather_limits is not None and heli.weather_limits.visibility_min_m == 2000


def test_demo_drone_5(reference: Reference) -> None:
    """Аппарат контрольного сценария 15.8."""
    d5 = next(v for v in reference.vehicles if v.id == "drone-5")
    assert (d5.mode, d5.payload_kg, d5.speed_kmh, d5.range_km, d5.reserve_factor) == ("drone", 5, 33.61155, 40, 0.8)
    assert (d5.prep_min, d5.unload_min, d5.load_min, d5.handover_min, d5.service_min, d5.site_charge_min) == (5, 5, 3, 0, 2, 30)
    assert d5.tariffs.model_dump() == {"fixed_rub": 0, "per_km_rub": 0, "per_hour_rub": 6000}
    d30 = next(v for v in reference.vehicles if v.id == "drone-30")
    assert d5.weather_limits == d30.weather_limits
    assert d5.provenance.kind == d5.tariffs_provenance.kind == "synthetic"
    # Плечо base → pad-north (11 203,9 м) — ровно 20 мин.
    assert 11.2039 / d5.speed_kmh * 60 == pytest.approx(20.0, abs=0.01)


def test_weather_presets(reference: Reference) -> None:
    w = {x.id: x.weather for x in reference.weather_presets}
    assert (w["favorable"].temperature_c, w["favorable"].wind_ms, w["favorable"].precipitation, w["favorable"].visibility_m) == (-12, 4, "none", 10000)
    assert (w["cautious"].temperature_c, w["cautious"].wind_ms, w["cautious"].precipitation, w["cautious"].visibility_m) == (-27, 9, "light", 3000)
    assert (w["adverse"].temperature_c, w["adverse"].wind_ms, w["adverse"].precipitation, w["adverse"].visibility_m) == (-38, 16, "heavy", 800)
    assert w["cautious"].factors.model_dump() == {"drone_speed": 0.9, "drone_range": 0.8, "car_speed": 0.8, "helicopter_speed": 0.95}
    assert w["adverse"].factors.model_dump() == {"drone_speed": 0.8, "drone_range": 0.7, "car_speed": 0.6, "helicopter_speed": 0.9}


def test_defaults_and_zones(reference: Reference) -> None:
    d = reference.defaults
    assert (d.downtime_rate_rub_per_min, d.deadline_h, d.simulation_speedup) == (10000, 2, 60)
    assert (d.drone_id, d.plan_drone_id) == ("drone-30", "drone-5")
    assert d.simulation_speedups == [30, 60, 120, 300]
    assert (d.road_snap_max_m, d.osrm_timeout_s, d.near_limit_ratio) == (500, 6, 0.8)
    z = {x.id: x for x in reference.comm_zones}
    assert (z["zone-1"].center_lat, z["zone-1"].center_lon, z["zone-1"].radius_m) == (60.4205, 111.7690, 1800)
    assert (z["zone-2"].center_lat, z["zone-2"].center_lon, z["zone-2"].radius_m) == (60.2000, 111.7750, 4000)
    ring = z["zone-1"].geometry.coordinates[0]
    assert ring[0] == ring[-1] and len(ring) > 32


def _all_provenance(obj: object, path: str = "") -> list[tuple[str, Provenance]]:
    from pydantic import BaseModel

    out: list[tuple[str, Provenance]] = []
    if isinstance(obj, Provenance):
        out.append((path, obj))
    elif isinstance(obj, BaseModel):
        for name in type(obj).model_fields:
            out += _all_provenance(getattr(obj, name), f"{path}.{name}" if path else name)
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            out += _all_provenance(item, f"{path}[{i}]")
    return out


def test_provenance_verified_only_for_osm_anchors(reference: Reference) -> None:
    data = Reference.model_validate(reference.model_dump()).model_copy(update={"sources": []})
    found = _all_provenance(data)
    assert found, "в справочниках нет происхождения"
    verified = [path for path, p in found if p.kind == "verified"]
    assert verified == [f"points[{i}].anchor.provenance" for i in range(7)]
    for path, p in found:
        assert p.source_id is not None, path
        if p.kind == "synthetic":
            assert p.note, f"{path}: у синтетического значения нет пояснения"
    for path, p in found:
        if p.kind == "verified":
            assert p.source_id == "osm"


def test_every_group_has_provenance(reference: Reference) -> None:
    for item in [*reference.points, *reference.vehicles, *reference.weather_presets, *reference.comm_zones, *reference.cargo_presets]:
        assert item.provenance.kind in ("verified", "synthetic", "unknown")
    for v in reference.vehicles:
        assert v.tariffs_provenance.kind == "synthetic"
    assert reference.defaults.provenance.kind == "synthetic"
    assert {s.id for s in reference.sources} >= {"osm", "osrm-demo", "openfreemap", "terrain-tiles", "maptiler", "case-materials", "polet-model"}


@pytest.fixture
def seed_copy(tmp_path: Path) -> Path:
    target = tmp_path / "seed"
    shutil.copytree(SEED_DIR, target)
    return target


def _edit(path: Path, fn) -> None:  # type: ignore[no-untyped-def]
    data = json.loads(path.read_text(encoding="utf-8"))
    fn(data)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def test_copy_loads(seed_copy: Path) -> None:
    assert len(load_reference(seed_copy).points) == 7


def test_invalid_value_reports_file_and_path(seed_copy: Path) -> None:
    _edit(seed_copy / "vehicles.json", lambda d: d[0].update(payload_kg=-5))
    with pytest.raises(ReferenceDataError, match=r"vehicles\.json[\s\S]*0\.payload_kg"):
        load_reference(seed_copy)


def test_extra_field_rejected(seed_copy: Path) -> None:
    _edit(seed_copy / "points.json", lambda d: d[1].update(colour="red"))
    with pytest.raises(ReferenceDataError, match=r"points\.json[\s\S]*1\.colour"):
        load_reference(seed_copy)


def test_broken_json(seed_copy: Path) -> None:
    (seed_copy / "defaults.json").write_text("{ broken", encoding="utf-8")
    with pytest.raises(ReferenceDataError, match="defaults.json: некорректный JSON"):
        load_reference(seed_copy)


def test_missing_file(seed_copy: Path) -> None:
    (seed_copy / "sources.json").unlink()
    with pytest.raises(ReferenceDataError, match="Не найден файл справочника"):
        load_reference(seed_copy)


def test_consistency_checks(seed_copy: Path) -> None:
    _edit(seed_copy / "defaults.json", lambda d: d.update(drone_id="pickup-4x4", plan_drone_id="heli-mi8"))
    _edit(seed_copy / "points.json", lambda d: d[2].update(id="pad-north"))
    _edit(seed_copy / "vehicles.json", lambda d: d[0].update(range_km=None))
    _edit(seed_copy / "comm_zones.json", lambda d: d[0]["provenance"].update(source_id="nowhere"))
    with pytest.raises(ReferenceDataError) as exc:
        load_reference(seed_copy)
    text = str(exc.value)
    assert "повторяющиеся id: pad-north" in text
    assert "drone_id = pickup-4x4" in text
    assert "plan_drone_id = heli-mi8" in text
    assert "у дрона drone-30 не задано range_km" in text
    assert "неизвестные источники: nowhere" in text


def test_request_seeds(reference: Reference) -> None:
    seeds = load_request_seeds(reference)
    assert [(s.id, s.seed_key) for s in seeds] == [(101, "demo-101"), (102, "demo-102"), (103, "demo-103"), (104, "demo-104")]
    by_id = {s.id: s for s in seeds}
    assert (by_id[101].origin_id, by_id[101].destination_id, by_id[101].priority) == ("base", "pad-north", "emergency")
    assert (by_id[101].created_offset_min, by_id[101].ready_offset_min, by_id[101].deadline_offset_min) == (-20, 0, 45)
    assert (by_id[101].causes_downtime, by_id[101].downtime_rate_rub_per_min) == (True, 10000)
    assert (by_id[102].origin_id, by_id[102].recipient_unit, by_id[102].ready_offset_min, by_id[102].deadline_offset_min) == (
        "pad-north", "Лаборатория", 40, 75
    )
    assert (by_id[102].cargo.units, by_id[102].cargo.weight_kg) == (1, 2)
    assert (by_id[103].destination_id, by_id[103].deadline_offset_min) == ("pad-south", 180)
    assert (by_id[104].origin_id, by_id[104].deadline_offset_min) == ("pad-south", 120)


def test_request_seed_rules_checked(seed_copy: Path, reference: Reference) -> None:
    def spoil(d: list) -> None:  # type: ignore[type-arg]
        d[0]["reason"] = None  # аварийная без причины
        d[1]["destination_id"] = "mars"
        d[2]["id"] = 101
        d[3]["deadline_offset_min"] = -30  # срок раньше готовности

    _edit(seed_copy / "requests.json", spoil)
    with pytest.raises(ReferenceDataError) as exc:
        load_request_seeds(reference, seed_copy)
    text = str(exc.value)
    assert "повторяющиеся id: 101" in text
    assert "нет такой точки mars" in text
    assert "Для аварийной заявки укажите причину" in text
    assert "Срок должен быть позже готовности" in text
