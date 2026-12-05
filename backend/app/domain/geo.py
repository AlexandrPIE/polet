"""Геометрия на сфере для модельных маршрутов.

Все координаты — пары ``(lon, lat)`` в градусах WGS-84, как в GeoJSON.
Расстояния — в метрах. Модуль чистый: без ввода-вывода и без зависимостей от моделей API.
"""

from collections.abc import Sequence
import math

EARTH_RADIUS_M = 6_371_008.8
"""Средний радиус Земли (IUGG), используется во всех расчётах расстояний."""

type LonLat = tuple[float, float]


def haversine_m(a: LonLat, b: LonLat) -> float:
    """Расстояние по дуге большого круга между точками ``(lon, lat)``, м."""
    lon1, lat1 = math.radians(a[0]), math.radians(a[1])
    lon2, lat2 = math.radians(b[0]), math.radians(b[1])
    dlat = lat2 - lat1
    dlon = lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def polyline_length_m(coords: Sequence[LonLat]) -> float:
    """Длина ломаной — сумма гаверсинусов звеньев, м."""
    return sum(haversine_m(coords[i], coords[i + 1]) for i in range(len(coords) - 1))


def _cumulative_m(coords: Sequence[LonLat]) -> list[float]:
    cum = [0.0]
    for i in range(len(coords) - 1):
        cum.append(cum[-1] + haversine_m(coords[i], coords[i + 1]))
    return cum


def point_along_polyline(coords: Sequence[LonLat], fraction: float) -> LonLat:
    """Точка на ломаной на доле ``fraction`` её длины (0 — начало, 1 — конец).

    Доля вне ``[0, 1]`` прижимается к краю. Внутри звена — линейная интерполяция
    координат (для звеньев в десятки километров погрешность пренебрежимо мала).
    """
    if len(coords) == 0:
        raise ValueError("Пустая ломаная")
    if len(coords) == 1:
        return (coords[0][0], coords[0][1])
    f = min(1.0, max(0.0, fraction))
    cum = _cumulative_m(coords)
    total = cum[-1]
    if total == 0:
        return (coords[0][0], coords[0][1])
    target = f * total
    for i in range(len(coords) - 1):
        seg = cum[i + 1] - cum[i]
        if target <= cum[i + 1] or i == len(coords) - 2:
            t = 0.0 if seg == 0 else (target - cum[i]) / seg
            t = min(1.0, max(0.0, t))
            (x0, y0), (x1, y1) = coords[i], coords[i + 1]
            return (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
    last = coords[-1]
    return (last[0], last[1])


def _to_local_m(p: LonLat, origin: LonLat) -> tuple[float, float]:
    """Локальная равнопромежуточная проекция с центром ``origin``: (x на восток, y на север), м."""
    lat0 = math.radians(origin[1])
    x = math.radians(p[0] - origin[0]) * math.cos(lat0) * EARTH_RADIUS_M
    y = math.radians(p[1] - origin[1]) * EARTH_RADIUS_M
    return x, y


def _from_local_m(x: float, y: float, origin: LonLat) -> LonLat:
    lat0 = math.radians(origin[1])
    lon = origin[0] + math.degrees(x / (EARTH_RADIUS_M * math.cos(lat0)))
    lat = origin[1] + math.degrees(y / EARTH_RADIUS_M)
    return (lon, lat)


def segment_circle_interval(
    a: LonLat, b: LonLat, center: LonLat, radius_m: float
) -> tuple[float, float] | None:
    """Часть отрезка ``a → b`` внутри круга, как интервал параметра ``t ∈ [0, 1]``.

    Расчёт в локальной плоской проекции с центром в центре круга.
    ``None`` — отрезок круг не пересекает (касание считается непересечением).
    """
    ax, ay = _to_local_m(a, center)
    bx, by = _to_local_m(b, center)
    dx, dy = bx - ax, by - ay
    qa = dx * dx + dy * dy
    qb = 2 * (ax * dx + ay * dy)
    qc = ax * ax + ay * ay - radius_m * radius_m
    if qa == 0:
        return (0.0, 1.0) if qc < 0 else None
    disc = qb * qb - 4 * qa * qc
    if disc <= 0:
        return None
    sq = math.sqrt(disc)
    t1 = (-qb - sq) / (2 * qa)
    t2 = (-qb + sq) / (2 * qa)
    lo, hi = max(0.0, t1), min(1.0, t2)
    if hi <= lo:
        return None
    return (lo, hi)


def polyline_circle_fractions(
    coords: Sequence[LonLat], center: LonLat, radius_m: float
) -> list[tuple[float, float]]:
    """Участки ломаной внутри круга как доли пути ``(from, to)``, по возрастанию.

    Доли считаются по длине ломаной (сумма гаверсинусов); соседние участки,
    сходящиеся в вершине, объединяются.
    """
    if len(coords) < 2:
        return []
    cum = _cumulative_m(coords)
    total = cum[-1]
    if total == 0:
        return []
    out: list[tuple[float, float]] = []
    for i in range(len(coords) - 1):
        interval = segment_circle_interval(coords[i], coords[i + 1], center, radius_m)
        if interval is None:
            continue
        seg = cum[i + 1] - cum[i]
        f_from = (cum[i] + interval[0] * seg) / total
        f_to = (cum[i] + interval[1] * seg) / total
        if out and abs(out[-1][1] - f_from) < 1e-9:
            out[-1] = (out[-1][0], f_to)
        else:
            out.append((f_from, f_to))
    return out


def circle_polygon(center: LonLat, radius_m: float, vertices: int = 64) -> list[LonLat]:
    """Замкнутое кольцо многоугольника, приближающего круг (для GeoJSON Polygon)."""
    if vertices < 3:
        raise ValueError("Нужно не меньше трёх вершин")
    ring: list[LonLat] = []
    for k in range(vertices):
        ang = 2 * math.pi * k / vertices
        ring.append(_from_local_m(radius_m * math.sin(ang), radius_m * math.cos(ang), center))
    ring.append(ring[0])
    return ring
