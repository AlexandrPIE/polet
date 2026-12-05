"""Загрузка и валидация справочников из ``data/seed/*.json`` (ARCHITECTURE §5).

Справочники только для чтения. Любая ошибка в файлах — ``ReferenceDataError`` с понятным
описанием: файл, путь к значению, причина. Приложение с испорченными справочниками не стартует.
"""

from collections import Counter
from collections.abc import Iterator
from datetime import datetime, timedelta
import json
from pathlib import Path
from typing import Any

from pydantic import BaseModel, TypeAdapter, ValidationError

from app.domain import geo
from app.domain.engine import FORMULA_VERSION
from app.config import SCENARIO_TZ
from app.domain.models import (
    CargoPreset,
    CommZone,
    Defaults,
    DowntimeRate,
    Id,
    IntId,
    Lat,
    Lon,
    Point,
    Polygon,
    Positive,
    Provenance,
    Reference,
    RequestCargo,
    RequestCreate,
    RequestPriority,
    Source,
    StrictModel,
    Vehicle,
    WeatherPreset,
)
from app.units import UNITS

SEED_DIR = Path(__file__).resolve().parent / "seed"

COMM_ZONE_POLYGON_VERTICES = 64


class ReferenceDataError(RuntimeError):
    """Справочник не прошёл проверку."""


class CommZoneSeed(StrictModel):
    """Зона без связи в файле справочника; многоугольник строится при загрузке."""

    id: Id
    name: str
    center_lat: Lat
    center_lon: Lon
    radius_m: Positive
    kind: str
    provenance: Provenance


def _read_json(path: Path) -> Any:
    if not path.is_file():
        raise ReferenceDataError(f"Не найден файл справочника: {path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ReferenceDataError(f"{path.name}: некорректный JSON, строка {exc.lineno}, столбец {exc.colno}: {exc.msg}") from exc


def _validate[T](path: Path, adapter: TypeAdapter[T]) -> T:
    raw = _read_json(path)
    try:
        return adapter.validate_python(raw)
    except ValidationError as exc:
        lines = []
        for err in exc.errors():
            loc = ".".join(str(p) for p in err["loc"]) or "(корень)"
            lines.append(f"  {loc}: {err['msg']}")
        raise ReferenceDataError(f"{path.name}: ошибки в справочнике:\n" + "\n".join(lines)) from exc


def _duplicates(ids: list[str]) -> list[str]:
    return sorted(i for i, n in Counter(ids).items() if n > 1)


def _walk_provenance(obj: Any) -> Iterator[Provenance]:
    if isinstance(obj, Provenance):
        yield obj
    elif isinstance(obj, BaseModel):
        for name in type(obj).model_fields:
            yield from _walk_provenance(getattr(obj, name))
    elif isinstance(obj, list | tuple):
        for item in obj:
            yield from _walk_provenance(item)
    elif isinstance(obj, dict):
        for item in obj.values():
            yield from _walk_provenance(item)


def _check_consistency(ref: Reference) -> None:
    problems: list[str] = []

    for label, ids in (
        ("points.json", [p.id for p in ref.points]),
        ("vehicles.json", [v.id for v in ref.vehicles]),
        ("weather_presets.json", [w.id for w in ref.weather_presets]),
        ("comm_zones.json", [z.id for z in ref.comm_zones]),
        ("cargo_presets.json", [c.id for c in ref.cargo_presets]),
        ("sources.json", [s.id for s in ref.sources]),
    ):
        if dup := _duplicates(ids):
            problems.append(f"{label}: повторяющиеся id: {', '.join(dup)}")

    point_ids = {p.id for p in ref.points}
    if not any(p.role == "base" for p in ref.points):
        problems.append("points.json: нет ни одной точки с ролью base")

    modes = Counter(v.mode for v in ref.vehicles)
    if modes["drone"] < 1:
        problems.append("vehicles.json: нужен хотя бы один дрон")
    if modes["car"] != 1:
        problems.append(f"vehicles.json: нужен ровно один автомобиль, найдено {modes['car']}")
    if modes["helicopter"] != 1:
        problems.append(f"vehicles.json: нужен ровно один вертолёт, найдено {modes['helicopter']}")
    for v in ref.vehicles:
        if v.mode == "drone":
            for field in ("range_km", "reserve_factor", "site_charge_min", "weather_limits"):
                if getattr(v, field) is None:
                    problems.append(f"vehicles.json: у дрона {v.id} не задано {field}")
        if v.mode == "helicopter" and v.weather_limits is None:
            problems.append(f"vehicles.json: у вертолёта {v.id} не заданы weather_limits")

    preset_ids = {w.id for w in ref.weather_presets}
    if preset_ids != {"favorable", "cautious", "adverse"}:
        problems.append("weather_presets.json: нужны ровно сценарии favorable, cautious, adverse")
    for w in ref.weather_presets:
        if w.weather.preset != w.id:
            problems.append(f"weather_presets.json: у сценария {w.id} weather.preset = {w.weather.preset}")

    d = ref.defaults
    for field in ("origin_id", "destination_id"):
        if getattr(d, field) not in point_ids:
            problems.append(f"defaults.json: {field} = {getattr(d, field)} — нет такой точки")
    if d.origin_id == d.destination_id:
        problems.append("defaults.json: origin_id и destination_id совпадают")
    drone_ids = {v.id for v in ref.vehicles if v.mode == "drone"}
    if d.drone_id not in drone_ids:
        problems.append(f"defaults.json: drone_id = {d.drone_id} — нет такого дрона")
    if d.plan_drone_id not in drone_ids:
        problems.append(f"defaults.json: plan_drone_id = {d.plan_drone_id} — нет такого дрона")
    if d.simulation_speedup not in d.simulation_speedups:
        problems.append("defaults.json: simulation_speedup не входит в simulation_speedups")
    for wp in d.air_waypoints:
        for pid in (wp.origin_id, wp.destination_id):
            if pid not in point_ids:
                problems.append(f"defaults.json: air_waypoints ссылается на неизвестную точку {pid}")

    source_ids = {s.id for s in ref.sources}
    missing = sorted({p.source_id for p in _walk_provenance(ref) if p.source_id and p.source_id not in source_ids})
    if missing:
        problems.append(f"Ссылки на неизвестные источники: {', '.join(missing)}")

    if problems:
        raise ReferenceDataError("Справочники не согласованы:\n" + "\n".join(f"  {p}" for p in problems))


def _build_zone(seed: CommZoneSeed) -> CommZone:
    ring = geo.circle_polygon((seed.center_lon, seed.center_lat), seed.radius_m, COMM_ZONE_POLYGON_VERTICES)
    return CommZone(
        id=seed.id,
        name=seed.name,
        center_lat=seed.center_lat,
        center_lon=seed.center_lon,
        radius_m=seed.radius_m,
        kind=seed.kind,  # type: ignore[arg-type]  # проверяется моделью CommZone
        geometry=Polygon(type="Polygon", coordinates=[ring]),
        provenance=seed.provenance,
    )


def load_reference(seed_dir: Path = SEED_DIR) -> Reference:
    """Прочитать и проверить все справочники. Бросает ``ReferenceDataError``."""
    points = _validate(seed_dir / "points.json", TypeAdapter(list[Point]))
    vehicles = _validate(seed_dir / "vehicles.json", TypeAdapter(list[Vehicle]))
    weather = _validate(seed_dir / "weather_presets.json", TypeAdapter(list[WeatherPreset]))
    zone_seeds = _validate(seed_dir / "comm_zones.json", TypeAdapter(list[CommZoneSeed]))
    cargo = _validate(seed_dir / "cargo_presets.json", TypeAdapter(list[CargoPreset]))
    defaults = _validate(seed_dir / "defaults.json", TypeAdapter(Defaults))
    sources = _validate(seed_dir / "sources.json", TypeAdapter(list[Source]))
    try:
        zones = [_build_zone(z) for z in zone_seeds]
    except ValidationError as exc:
        raise ReferenceDataError(f"comm_zones.json: {exc}") from exc

    ref = Reference(
        formula_version=FORMULA_VERSION,
        points=points,
        vehicles=vehicles,
        weather_presets=weather,
        comm_zones=zones,
        cargo_presets=cargo,
        defaults=defaults,
        sources=sources,
        units=UNITS,
    )
    _check_consistency(ref)
    return ref


def point_by_id(ref: Reference, point_id: str) -> Point | None:
    return next((p for p in ref.points if p.id == point_id), None)


def vehicle_by_id(ref: Reference, vehicle_id: str) -> Vehicle | None:
    return next((v for v in ref.vehicles if v.id == vehicle_id), None)


# ---------------------------------------------------------------------------
# Сиды заявок очереди (ARCHITECTURE §15.3)
# ---------------------------------------------------------------------------


class RequestSeed(StrictModel):
    """Синтетическая заявка очереди в ``requests.json``. Моменты — смещения в минутах от часов сценария."""

    id: IntId
    seed_key: Id
    origin_id: Id
    destination_id: Id
    recipient_unit: str | None
    cargo: RequestCargo
    created_offset_min: float
    ready_offset_min: float
    deadline_offset_min: float
    priority: RequestPriority
    reason: str | None
    causes_downtime: bool
    downtime_rate_rub_per_min: DowntimeRate | None

    def at(self, clock: datetime, offset_min: float) -> datetime:
        return clock + timedelta(minutes=offset_min)

    def to_create(self, clock: datetime) -> RequestCreate:
        """Поля заявки для часов сценария ``clock``; проверяются теми же правилами, что ввод оператора."""
        return RequestCreate(
            origin_id=self.origin_id,
            destination_id=self.destination_id,
            recipient_unit=self.recipient_unit,
            cargo=self.cargo,
            ready_at=self.at(clock, self.ready_offset_min),
            deadline_at=self.at(clock, self.deadline_offset_min),
            priority=self.priority,
            reason=self.reason,
            causes_downtime=self.causes_downtime,
            downtime_rate_rub_per_min=self.downtime_rate_rub_per_min,
        )


_SEED_CHECK_CLOCK = datetime(2026, 12, 5, 9, 0, tzinfo=SCENARIO_TZ)


def load_request_seeds(reference: Reference, seed_dir: Path = SEED_DIR) -> list[RequestSeed]:
    """Прочитать и проверить ``requests.json``: правила заявки, известные точки, уникальные id и ключи."""
    path = seed_dir / "requests.json"
    seeds = _validate(path, TypeAdapter(list[RequestSeed]))
    problems: list[str] = []
    if dup := _duplicates([str(r.id) for r in seeds]):
        problems.append(f"повторяющиеся id: {', '.join(dup)}")
    if dup := _duplicates([r.seed_key for r in seeds]):
        problems.append(f"повторяющиеся seed_key: {', '.join(dup)}")
    point_ids = {p.id for p in reference.points}
    for i, r in enumerate(seeds):
        for field in ("origin_id", "destination_id"):
            if getattr(r, field) not in point_ids:
                problems.append(f"{i}.{field}: нет такой точки {getattr(r, field)}")
        try:
            r.to_create(_SEED_CHECK_CLOCK)
        except ValidationError as exc:
            for err in exc.errors():
                loc = ".".join(str(x) for x in err["loc"])
                problems.append(f"{i} (id {r.id}).{loc}: {err['msg']}")
    if problems:
        raise ReferenceDataError(f"{path.name}: ошибки в сидах заявок:\n" + "\n".join(f"  {p}" for p in problems))
    return seeds
