"""Фабрика ``ResolvedParams`` для тестов ядра: точки, транспорт и погода — из справочников, воздушный
маршрут — настоящий (``build_air_route``), дорожный — задаётся тестом (без сети)."""

from typing import Any

from app.data.reference import point_by_id, vehicle_by_id
from app.domain.air_route import build_air_route
from app.domain.models import (
    Infrastructure,
    LegCargo,
    LineString,
    Provenance,
    Reference,
    ResolvedParams,
    ResolvedVehicles,
    RoadRoute,
    RoadRouteStatus,
    ScenarioParams,
    Vehicle,
    VehicleOverrides,
    Weather,
)

DEMO_ROAD_M = 14_140.0
"""Дорожное плечо base → pad-north, принятое в контрольном примере §7.8."""

_UNSET: Any = object()


def leg(
    *, units: int = 1, weight_kg: float = 1.0, divisible: bool = True, ready_s: float = 0.0,
    deadline_s: float | None = None, name: str = "Груз", request_id: int | None = None,
) -> LegCargo:
    return LegCargo(
        request_id=request_id, name=name, units=units, weight_kg=weight_kg, divisible=divisible,
        ready_s=ready_s, deadline_s=deadline_s,
    )


def demo_forward() -> LegCargo:
    """Демо-расчёт §5.5: «Датчики и комплектующие» 6 кг / 2 шт, делимый, срок 2 ч."""
    return leg(name="Датчики и комплектующие", units=2, weight_kg=6, divisible=True, ready_s=0, deadline_s=7200)


def demo_return() -> LegCargo:
    """Демо-расчёт §5.5: «Проба нефти» 3 кг, 1 место, готов через 40 мин; срока нет."""
    return leg(name="Проба нефти", units=1, weight_kg=3, divisible=False, ready_s=2400, deadline_s=None)


def road_route(
    origin_id: str, destination_id: str, status: RoadRouteStatus = "ok", distance_m: float | None = DEMO_ROAD_M,
    snap_origin_m: float | None = None, snap_destination_m: float | None = None,
) -> RoadRoute:
    ok = status == "ok"
    return RoadRoute(
        origin_id=origin_id,
        destination_id=destination_id,
        status=status,
        distance_m=distance_m if ok else None,
        geometry=LineString(type="LineString", coordinates=[(111.77, 60.35), (111.75, 60.45)]) if ok else None,
        duration_s=None,
        snap_origin_m=snap_origin_m,
        snap_destination_m=snap_destination_m,
        provider="test",
        fetched_at=None,
        from_cache=True,
        provenance=Provenance(kind="verified", source_id="osm"),
    )


def weather_preset(reference: Reference, preset_id: str) -> Weather:
    return next(w.weather for w in reference.weather_presets if w.id == preset_id)


def make_resolved(
    reference: Reference,
    *,
    origin_id: str = "base",
    destination_id: str = "pad-north",
    drone_id: str = "drone-30",
    weather: Weather | str = "favorable",
    forward: LegCargo | None = None,
    return_cargo: LegCargo | None = _UNSET,
    road: RoadRoute | None = None,
    infrastructure: dict[str, Any] | None = None,
    vehicle_updates: dict[str, dict[str, Any]] | None = None,
    downtime_applies: bool = True,
    downtime_rate_rub_per_min: float | None = 10_000.0,
    near_limit_ratio: float = 0.8,
    air_distance_m: float | None = None,
    drone_route: str = "direct",
) -> ResolvedParams:
    """По умолчанию — демо-расчёт §7.8: base → pad-north, drone-30, благоприятная погода, ставка 10 000 ₽/мин.

    ``air_distance_m`` — заменить длину воздушного плеча (геометрия остаётся настоящей).
    """
    origin = point_by_id(reference, origin_id)
    destination = point_by_id(reference, destination_id)
    assert origin is not None and destination is not None
    air = build_air_route(origin, destination, reference.comm_zones)
    if air_distance_m is not None:
        air = air.model_copy(update={"distance_m": air_distance_m})
    w = weather_preset(reference, weather) if isinstance(weather, str) else weather

    infra = Infrastructure(
        pad_origin=origin.pad,
        pad_destination=destination.pad,
        charging_base=origin.charging,
        charging_site=destination.charging,
        connectivity=(air.detour if drone_route == "detour" and air.detour else air).default_connectivity,
    )
    if infrastructure:
        infra = infra.model_copy(update=infrastructure)

    def vehicle(vid: str, mode: str) -> Vehicle:
        v = vehicle_by_id(reference, vid)
        assert v is not None
        updates = (vehicle_updates or {}).get(mode)
        return Vehicle.model_validate({**v.model_dump(), **updates}) if updates else v

    car_id = next(v.id for v in reference.vehicles if v.mode == "car")
    heli_id = next(v.id for v in reference.vehicles if v.mode == "helicopter")
    return ResolvedParams(
        origin=origin,
        destination=destination,
        scenario=ScenarioParams(
            drone_id=drone_id, weather=w, infrastructure=infra,
            vehicle_overrides=VehicleOverrides(drone=None, car=None, helicopter=None),
            drone_route=drone_route,  # type: ignore[arg-type]
        ),
        vehicles=ResolvedVehicles(
            drone=vehicle(drone_id, "drone"), car=vehicle(car_id, "car"), helicopter=vehicle(heli_id, "helicopter"),
        ),
        forward=forward if forward is not None else demo_forward(),
        return_cargo=demo_return() if return_cargo is _UNSET else return_cargo,
        downtime_applies=downtime_applies,
        downtime_rate_rub_per_min=downtime_rate_rub_per_min if downtime_applies else None,
        air_route=air,
        road_route=road if road is not None else road_route(origin_id, destination_id),
        near_limit_ratio=near_limit_ratio,
        provenance_map={},
    )


# --- Контрольный сценарий §15.8: часы 09:00, заявки 101 и 102, drone-5 -------------------------------


def request_101() -> LegCargo:
    """Датчик давления, 1 место, 4 кг, неделимый; готов 09:00, срок 09:45."""
    return leg(name="Датчик давления", units=1, weight_kg=4, divisible=False, ready_s=0, deadline_s=2700,
               request_id=101)


def request_102(*, ready_s: float = 2400, deadline_s: float | None = 4500, weight_kg: float = 2,
                units: int = 1, divisible: bool = False) -> LegCargo:
    """Пробы нефти, 1 место, 2 кг; готовы 09:40, срок 10:15."""
    return leg(name="Пробы нефти", units=units, weight_kg=weight_kg, divisible=divisible, ready_s=ready_s,
               deadline_s=deadline_s, request_id=102)


def plan_resolved(reference: Reference, *, return_cargo: LegCargo | None, forward: LegCargo | None = None,
                  **kwargs: Any) -> ResolvedParams:
    """Вызов ядра плана §15.4: прямая заявка 101, drone-5, простой 10 000 ₽/мин."""
    return make_resolved(
        reference, drone_id="drone-5", forward=forward if forward is not None else request_101(),
        return_cargo=return_cargo, **kwargs,
    )
