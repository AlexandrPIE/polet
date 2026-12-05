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


# ---------------------------------------------------------------------------
# Обход кругов (зон без связи)
# ---------------------------------------------------------------------------

type Circle = tuple[LonLat, float]
"""Круг: центр ``(lon, lat)`` и радиус, м."""

_ARC_STEP_RAD = math.radians(5)


def _margin_m(radius_m: float) -> float:
    """Запас обхода: не ближе 150 м и не меньше 5 % радиуса от границы зоны."""
    return max(150.0, 0.05 * radius_m)


def _seg_hits_circle(ax: float, ay: float, bx: float, by: float, cx: float, cy: float, r: float) -> float | None:
    """Параметр входа отрезка в круг (плоскость, м); ``None`` — не пересекает (касание — не пересечение)."""
    dx, dy = bx - ax, by - ay
    fx, fy = ax - cx, ay - cy
    qa = dx * dx + dy * dy
    qb = 2 * (fx * dx + fy * dy)
    qc = fx * fx + fy * fy - r * r
    if qa == 0:
        return 0.0 if qc < 0 else None
    disc = qb * qb - 4 * qa * qc
    if disc <= 0:
        return None
    sq = math.sqrt(disc)
    t1, t2 = (-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa)
    lo, hi = max(0.0, t1), min(1.0, t2)
    return lo if hi > lo else None


def _around(
    p: tuple[float, float], q: tuple[float, float], c: tuple[float, float], r: float
) -> list[tuple[float, float]] | None:
    """Кратчайший путь ``p → q`` в обход круга: касательная, дуга, касательная. Вершины без ``p``, с точкой схода
    с дуги последней (``q`` не входит). ``None`` — ``p`` или ``q`` внутри круга."""
    dp, dq = math.hypot(p[0] - c[0], p[1] - c[1]), math.hypot(q[0] - c[0], q[1] - c[1])
    if dp <= r or dq <= r:
        return None
    tp, tq = math.atan2(p[1] - c[1], p[0] - c[0]), math.atan2(q[1] - c[1], q[0] - c[0])
    ap, aq = math.acos(r / dp), math.acos(r / dq)
    tangents = math.sqrt(dp * dp - r * r) + math.sqrt(dq * dq - r * r)
    # По часовой: касание в tp − ap, сход в tq + aq; против часовой: tp + ap → tq − aq.
    cw_start, cw_end = tp - ap, tq + aq
    cw_sweep = -((cw_start - cw_end) % (2 * math.pi))
    ccw_start, ccw_end = tp + ap, tq - aq
    ccw_sweep = (ccw_end - ccw_start) % (2 * math.pi)
    start, sweep = (cw_start, cw_sweep) if tangents + r * -cw_sweep <= tangents + r * ccw_sweep else (ccw_start, ccw_sweep)
    steps = max(1, math.ceil(abs(sweep) / _ARC_STEP_RAD))
    # Хорды многоугольника не заходят внутрь круга радиуса r: вершины — на радиусе r / cos(шаг / 2).
    rv = r / math.cos(abs(sweep) / steps / 2)
    out = [(c[0] + r * math.cos(start), c[1] + r * math.sin(start))]
    for k in range(1, steps):
        ang = start + sweep * k / steps
        out.append((c[0] + rv * math.cos(ang), c[1] + rv * math.sin(ang)))
    end = start + sweep
    out.append((c[0] + r * math.cos(end), c[1] + r * math.sin(end)))
    return out


def detour_polyline(coords: Sequence[LonLat], circles: Sequence[Circle]) -> list[LonLat] | None:
    """Ломаная в обход кругов по кратчайшей касательной траектории с запасом (:func:`_margin_m`).

    Круги обходятся по очереди вдоль пути, каждый — с той стороны, где путь короче. ``None`` — обход не нужен
    (ломаная круги не пересекает) или не построен: конец пути внутри круга с запасом, круги перекрываются так,
    что итоговая ломаная всё равно задевает круг.
    """
    if len(coords) < 2 or not circles:
        return None
    if not any(polyline_circle_fractions(coords, center, r) for center, r in circles):
        return None
    origin = coords[0]
    local = [_to_local_m(p, origin) for p in coords]
    zones = [(_to_local_m(center, origin), r + _margin_m(r)) for center, r in circles]
    eps = 1e-6
    path: list[tuple[float, float]] = [local[0]]
    for target in local[1:]:
        for _ in range(4 * len(zones) + 4):
            cur = path[-1]
            hits = [
                (t, z)
                for z in zones
                if (t := _seg_hits_circle(*cur, *target, *z[0], z[1] * (1 - eps))) is not None
            ]
            if not hits:
                path.append(target)
                break
            _, (center, radius) = min(hits, key=lambda h: h[0])
            arc = _around(cur, target, center, radius)
            if arc is None:
                return None
            path.extend(arc)
        else:
            return None
    out = [_from_local_m(x, y, origin) for x, y in path]
    out[0], out[-1] = coords[0], coords[-1]
    if any(polyline_circle_fractions(out, center, r) for center, r in circles):
        return None
    return out
