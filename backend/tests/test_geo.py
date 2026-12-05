"""Геометрия: контрольные числа ARCHITECTURE §5.1 и §5.4."""

import math

import pytest

from app.domain import geo
from app.domain.air_route import build_air_route, waypoints_for
from app.domain.models import AirWaypoints, Reference

BASE = (111.772751, 60.358604)
PAD_NORTH = (111.754850, 60.458974)
ZONE_1 = ((111.7690, 60.4205), 1800.0)
ZONE_2 = ((111.7750, 60.2000), 4000.0)


def test_earth_radius() -> None:
    assert geo.EARTH_RADIUS_M == 6_371_008.8


def test_haversine_base_to_pad_north() -> None:
    assert geo.haversine_m(BASE, PAD_NORTH) == pytest.approx(11_203.9, abs=0.5)


def test_haversine_known_pairs() -> None:
    # Один градус дуги меридиана: R × π / 180.
    assert geo.haversine_m((0.0, 0.0), (0.0, 1.0)) == pytest.approx(geo.EARTH_RADIUS_M * math.pi / 180, rel=1e-12)
    # Один градус по экватору — то же.
    assert geo.haversine_m((0.0, 0.0), (1.0, 0.0)) == pytest.approx(geo.EARTH_RADIUS_M * math.pi / 180, rel=1e-12)
    # Четверть окружности: от экватора до полюса.
    assert geo.haversine_m((10.0, 0.0), (10.0, 90.0)) == pytest.approx(geo.EARTH_RADIUS_M * math.pi / 2, rel=1e-12)
    # Симметрия и ноль.
    assert geo.haversine_m(PAD_NORTH, BASE) == pytest.approx(geo.haversine_m(BASE, PAD_NORTH))
    assert geo.haversine_m(BASE, BASE) == 0.0


# Расстояния по прямой от базы, км (§5.1, округление до 0,1).
@pytest.mark.parametrize(
    ("point_id", "expected_km"),
    [
        ("pad-north", 11.2),
        ("pad-east", 6.6),
        ("pad-south", 7.8),
        ("pad-west", 15.8),
        ("pad-far", 33.8),
        ("pad-taiga", 33.7),
    ],
)
def test_distances_from_base_match_spec(reference: Reference, point_id: str, expected_km: float) -> None:
    points = {p.id: p for p in reference.points}
    base, target = points["base"], points[point_id]
    d_m = geo.haversine_m((base.lon, base.lat), (target.lon, target.lat))
    assert round(d_m / 1000, 1) == expected_km


def test_polyline_length() -> None:
    mid = geo.point_along_polyline([BASE, PAD_NORTH], 0.5)
    assert geo.polyline_length_m([BASE, mid, PAD_NORTH]) == pytest.approx(geo.haversine_m(BASE, PAD_NORTH), abs=0.5)
    # Ломаная с изломом длиннее отрезка, и длина — сумма звеньев.
    corner = (BASE[0], PAD_NORTH[1])
    length = geo.polyline_length_m([BASE, corner, PAD_NORTH])
    assert length == pytest.approx(geo.haversine_m(BASE, corner) + geo.haversine_m(corner, PAD_NORTH))
    assert length > geo.haversine_m(BASE, PAD_NORTH)
    assert geo.polyline_length_m([BASE]) == 0.0


def test_point_along_polyline() -> None:
    line = [BASE, PAD_NORTH]
    assert geo.point_along_polyline(line, 0.0) == pytest.approx(BASE)
    assert geo.point_along_polyline(line, 1.0) == pytest.approx(PAD_NORTH)
    assert geo.point_along_polyline(line, -0.3) == pytest.approx(BASE)
    assert geo.point_along_polyline(line, 1.7) == pytest.approx(PAD_NORTH)
    p = geo.point_along_polyline(line, 0.25)
    total = geo.haversine_m(BASE, PAD_NORTH)
    assert geo.haversine_m(BASE, p) == pytest.approx(0.25 * total, abs=1.0)


def test_point_along_polyline_multi_segment() -> None:
    a, b, c = (0.0, 0.0), (0.0, 1.0), (0.0, 3.0)  # звенья 1:2 по длине
    assert geo.point_along_polyline([a, b, c], 1 / 3) == pytest.approx(b, abs=1e-9)
    assert geo.point_along_polyline([a, b, c], 2 / 3) == pytest.approx((0.0, 2.0), abs=1e-9)


@pytest.mark.parametrize(
    ("dest", "zone", "expected"),
    [
        ((111.754850, 60.458974), ZONE_1, (0.457, 0.770)),  # base → pad-north
        ((111.791700, 60.055900), ZONE_2, (0.405, 0.642)),  # base → pad-taiga
        ((111.800228, 60.662403), ZONE_1, (0.152, 0.254)),  # base → pad-far
    ],
)
def test_circle_intersection_fractions(dest: geo.LonLat, zone: tuple[geo.LonLat, float], expected: tuple[float, float]) -> None:
    segments = geo.polyline_circle_fractions([BASE, dest], zone[0], zone[1])
    assert len(segments) == 1
    assert segments[0][0] == pytest.approx(expected[0], abs=0.001)
    assert segments[0][1] == pytest.approx(expected[1], abs=0.001)


def test_no_intersection_and_tangent() -> None:
    # base → pad-east зон не задевает.
    assert geo.polyline_circle_fractions([BASE, (111.821086, 60.412947)], *ZONE_1) == []
    assert geo.polyline_circle_fractions([BASE, (111.821086, 60.412947)], *ZONE_2) == []
    # Отрезок, касающийся круга, пересечением не считается.
    center = (0.0, 0.0)
    r = 1000.0
    dy = math.degrees(r / geo.EARTH_RADIUS_M)
    assert geo.segment_circle_interval((-1.0, dy), (1.0, dy), center, r) is None


def test_segment_inside_and_partial() -> None:
    center = (0.0, 0.0)
    assert geo.segment_circle_interval((-0.001, 0.0), (0.001, 0.0), center, 10_000.0) == (0.0, 1.0)
    interval = geo.segment_circle_interval((0.0, 0.0), (0.0, 1.0), center, 1000.0)
    assert interval is not None
    assert interval[0] == 0.0
    # 1000 м из ≈111 195 м отрезка.
    assert interval[1] == pytest.approx(1000.0 / geo.haversine_m((0.0, 0.0), (0.0, 1.0)), rel=1e-6)


def test_polyline_crossing_circle_twice_and_merge() -> None:
    center = (0.0, 0.0)
    r = 1000.0
    # Ломаная через центр с вершиной в центре — один слитый участок.
    d = math.degrees(2000.0 / geo.EARTH_RADIUS_M)
    merged = geo.polyline_circle_fractions([(-d, 0.0), (0.0, 0.0), (d, 0.0)], center, r)
    assert len(merged) == 1
    assert merged[0] == pytest.approx((0.25, 0.75), abs=1e-6)
    # Ломаная, дважды проходящая круг, — два участка по возрастанию.
    far = math.degrees(5000.0 / geo.EARTH_RADIUS_M)
    twice = geo.polyline_circle_fractions([(-d, 0.0), (d, 0.0), (d, far), (-d, far), (-d, 0.0), (d, 0.0)], center, r)
    assert len(twice) == 2
    assert twice[0][1] < twice[1][0]


def test_circle_polygon() -> None:
    center, r = ZONE_1
    ring = geo.circle_polygon(center, r, 32)
    assert len(ring) == 33
    assert ring[0] == ring[-1]
    for p in ring:
        assert geo.haversine_m(center, p) == pytest.approx(r, rel=0.002)


def test_build_air_route_base_to_pad_north(reference: Reference) -> None:
    points = {p.id: p for p in reference.points}
    route = build_air_route(points["base"], points["pad-north"], reference.comm_zones)
    assert route.distance_m == pytest.approx(11_203.9, abs=0.5)
    assert route.geometry.coordinates[0] == (points["base"].lon, points["base"].lat)
    assert route.geometry.coordinates[-1] == (points["pad-north"].lon, points["pad-north"].lat)
    assert [s.zone_id for s in route.comm_segments] == ["zone-1"]
    assert route.comm_segments[0].from_fraction == pytest.approx(0.457, abs=0.001)
    assert route.comm_segments[0].to_fraction == pytest.approx(0.770, abs=0.001)
    assert route.default_connectivity == "partial"
    assert route.provenance.kind == "synthetic"


def test_air_route_default_connectivity(reference: Reference) -> None:
    points = {p.id: p for p in reference.points}
    zones = reference.comm_zones
    assert build_air_route(points["base"], points["pad-east"], zones).default_connectivity == "full"
    assert build_air_route(points["base"], points["pad-far"], zones).default_connectivity == "unknown"
    assert build_air_route(points["base"], points["pad-taiga"], zones).default_connectivity == "partial"


def test_air_route_with_waypoints(reference: Reference) -> None:
    points = {p.id: p for p in reference.points}
    wp = (111.70, 60.40)
    route = build_air_route(points["base"], points["pad-north"], reference.comm_zones, [wp])
    assert len(route.geometry.coordinates) == 3
    assert route.distance_m == pytest.approx(geo.polyline_length_m(route.geometry.coordinates))
    assert route.distance_m > 11_203.9


def test_waypoints_for_reverse_direction() -> None:
    items = [AirWaypoints(origin_id="base", destination_id="pad-north", waypoints=[(1.0, 2.0), (3.0, 4.0)])]
    assert waypoints_for("base", "pad-north", items) == [(1.0, 2.0), (3.0, 4.0)]
    assert waypoints_for("pad-north", "base", items) == [(3.0, 4.0), (1.0, 2.0)]
    assert waypoints_for("base", "pad-east", items) == []


# --- Обход зон без связи ---------------------------------------------------------------------------------------


def test_detour_polyline_avoids_circle_and_is_shortest_side() -> None:
    a, b = (111.0, 60.0), (111.0, 60.2)
    center = (111.002, 60.1)  # чуть восточнее линии: обход с запада короче
    circle = (center, 2_000.0)
    out = geo.detour_polyline([a, b], [circle])
    assert out is not None
    assert out[0] == a and out[-1] == b
    assert geo.polyline_circle_fractions(out, center, 2_000.0) == []
    assert geo.polyline_length_m(out) > geo.polyline_length_m([a, b])
    assert min(lon for lon, _ in out) < 111.0  # обход с запада
    for p in out[1:-1]:
        assert geo.haversine_m(p, center) >= 2_000.0


def test_detour_polyline_not_needed_or_impossible() -> None:
    a, b = (111.0, 60.0), (111.0, 60.2)
    assert geo.detour_polyline([a, b], [((111.5, 60.1), 1_000.0)]) is None  # не пересекает
    assert geo.detour_polyline([a, b], [((111.0, 60.2005), 1_000.0)]) is None  # конец внутри зоны
    assert geo.detour_polyline([a, b], []) is None


def test_build_air_route_detour_base_to_pad_north(reference: Reference) -> None:
    points = {p.id: p for p in reference.points}
    route = build_air_route(points["base"], points["pad-north"], reference.comm_zones)
    detour = route.detour
    assert detour is not None
    assert detour.detour is None
    assert detour.comm_segments == []
    assert detour.default_connectivity == "full"
    assert detour.provenance.kind == "synthetic" and "обход" in (detour.provenance.note or "")
    assert route.distance_m < detour.distance_m < route.distance_m * 1.1
    assert detour.distance_m == pytest.approx(geo.polyline_length_m(detour.geometry.coordinates))
    assert detour.geometry.coordinates[0] == route.geometry.coordinates[0]
    assert detour.geometry.coordinates[-1] == route.geometry.coordinates[-1]


def test_build_air_route_without_zones_has_no_detour(reference: Reference) -> None:
    points = {p.id: p for p in reference.points}
    assert build_air_route(points["base"], points["pad-east"], reference.comm_zones).detour is None
