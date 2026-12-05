"""Модельный воздушный маршрут (ARCHITECTURE §8, «Воздушный»). Чистая функция."""

from collections.abc import Sequence

from app.domain import geo
from app.domain.models import (
    AirRoute,
    AirWaypoints,
    CommSegment,
    CommZone,
    Connectivity,
    LineString,
    Point,
    Provenance,
)

AIR_ROUTE_PROVENANCE = Provenance(
    kind="synthetic",
    source_id="polet-model",
    note="Модельная линия между точками: не фактическая траектория и не разрешение на полёт",
)


def waypoints_for(origin_id: str, destination_id: str, overrides: Sequence[AirWaypoints]) -> list[geo.LonLat]:
    """Промежуточные точки из конфигурации; для обратного направления — в обратном порядке."""
    for item in overrides:
        if item.origin_id == origin_id and item.destination_id == destination_id:
            return [(lon, lat) for lon, lat in item.waypoints]
        if item.origin_id == destination_id and item.destination_id == origin_id:
            return [(lon, lat) for lon, lat in reversed(item.waypoints)]
    return []


def default_connectivity(origin: Point, destination: Point, segments: Sequence[CommSegment]) -> Connectivity:
    """Правило §5.4: unknown, если покрытие любой точки не оценивалось; partial при пересечении зоны; иначе full."""
    if not origin.coverage_known or not destination.coverage_known:
        return "unknown"
    if segments:
        return "partial"
    return "full"


DETOUR_PROVENANCE = Provenance(
    kind="synthetic",
    source_id="polet-model",
    note=(
        "Модельный обход зон без связи по кратчайшей траектории с запасом от границы: "
        "не фактическая траектория и не разрешение на полёт"
    ),
)


def build_air_route(
    origin: Point,
    destination: Point,
    zones: Sequence[CommZone],
    waypoints: Sequence[geo.LonLat] = (),
) -> AirRoute:
    """Прямой маршрут; если он пересекает зоны без связи — с обходом ``detour`` (если обход построен)."""
    coords: list[geo.LonLat] = [(origin.lon, origin.lat), *waypoints, (destination.lon, destination.lat)]
    direct = _route(origin, destination, zones, coords, AIR_ROUTE_PROVENANCE)
    if not direct.comm_segments:
        return direct
    around = geo.detour_polyline(coords, [((z.center_lon, z.center_lat), z.radius_m) for z in zones])
    if around is None:
        return direct
    detour = _route(origin, destination, zones, around, DETOUR_PROVENANCE)
    return direct.model_copy(update={"detour": detour})


def _route(
    origin: Point,
    destination: Point,
    zones: Sequence[CommZone],
    coords: list[geo.LonLat],
    provenance: Provenance,
) -> AirRoute:
    segments: list[CommSegment] = []
    for zone in zones:
        for f_from, f_to in geo.polyline_circle_fractions(coords, (zone.center_lon, zone.center_lat), zone.radius_m):
            segments.append(CommSegment(zone_id=zone.id, from_fraction=f_from, to_fraction=f_to))
    segments.sort(key=lambda s: s.from_fraction)
    return AirRoute(
        origin_id=origin.id,
        destination_id=destination.id,
        geometry=LineString(type="LineString", coordinates=coords),
        distance_m=geo.polyline_length_m(coords),
        comm_segments=segments,
        default_connectivity=default_connectivity(origin, destination, segments),
        provenance=provenance,
    )
