"""Дорожный маршрут автомобиля: OSRM + кэш в SQLite + снимок в репозитории (ARCHITECTURE §8, D6, D7).

1. Пара есть в таблице ``road_routes`` → ответ из кэша (``from_cache = true``, дата получения).
2. Нет (или ``refresh``) → OSRM ``route/v1/driving/{lon,lat;lon,lat}?overview=full&geometries=geojson``
   через ``httpx`` (у системного Python нет корневых сертификатов для ``urllib``), тайм-аут
   ``OSRM_TIMEOUT_S``, заголовок ``User-Agent: polet-demo``. В запросе — только координаты точек.
3. Привязка любой точки к дороге дальше ``ROAD_SNAP_MAX_M`` → ``snap_too_far`` (с расстояниями привязки);
   нет маршрута → ``not_found``; сеть, тайм-аут, 5xx, неожиданный ответ → ``unavailable``.
4. ``ok``, ``not_found`` и ``snap_too_far`` пишутся в кэш; ``unavailable`` — нет.

``ROUTING_MODE``: ``live`` — как выше; ``cache_only`` — только кэш, промах → ``unavailable``;
``off`` — маршрутизация выключена, всегда ``unavailable`` (проверка сценариев отказа).

Длина маршрута считается по той же геометрии, что рисуется на карте (D7): сумма гаверсинусов звеньев.
Длительность OSRM сохраняется как справочная и в расчёт не входит.
"""

from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime
import json
import logging
from pathlib import Path
from typing import Any

import httpx

from app.config import Settings
from app.data.reference import SEED_DIR
from app.domain import geo
from app.domain.models import LineString, Point, Provenance, RoadRoute
from app.storage import repo
from app.storage.db import connection

log = logging.getLogger("polet.routing")

PROVIDER = "osrm"
SOURCE_ID = "osrm-demo"
USER_AGENT = "polet-demo"
SNAPSHOT_PATH = SEED_DIR / "road_cache.json"


def osrm_url(base_url: str, origin: Point, destination: Point) -> str:
    coords = f"{origin.lon:.6f},{origin.lat:.6f};{destination.lon:.6f},{destination.lat:.6f}"
    return f"{base_url.rstrip('/')}/route/v1/driving/{coords}"


def _unavailable(origin: Point, destination: Point) -> repo.RoadRouteRecord:
    return repo.RoadRouteRecord(
        origin_id=origin.id,
        destination_id=destination.id,
        status="unavailable",
        distance_m=None,
        geometry=None,
        snap_origin_m=None,
        snap_destination_m=None,
        duration_s=None,
        provider=PROVIDER,
        fetched_at=None,
    )


def _snaps(body: dict[str, Any]) -> tuple[float | None, float | None]:
    waypoints = body.get("waypoints")
    if not isinstance(waypoints, list) or len(waypoints) < 2:
        return None, None

    def dist(w: Any) -> float | None:
        value = w.get("distance") if isinstance(w, dict) else None
        return float(value) if isinstance(value, int | float) else None

    return dist(waypoints[0]), dist(waypoints[-1])


def _parse(
    origin: Point, destination: Point, status_code: int, body: Any, snap_max_m: float, fetched_at: datetime
) -> repo.RoadRouteRecord:
    """Ответ OSRM → запись кэша. Неожиданный ответ → ``unavailable``."""
    base = _unavailable(origin, destination)
    if not isinstance(body, dict):
        return base
    code = body.get("code")
    snap_o, snap_d = _snaps(body)
    common: dict[str, Any] = {"snap_origin_m": snap_o, "snap_destination_m": snap_d, "fetched_at": fetched_at}

    if code == "NoRoute":
        return replace(base, status="not_found", **common)
    if code == "NoSegment":
        # Точку не удалось привязать ни к одному участку дороги.
        return replace(base, status="snap_too_far", **common)
    if code != "Ok" or status_code != 200:
        return base

    if any(s is not None and s > snap_max_m for s in (snap_o, snap_d)):
        return replace(base, status="snap_too_far", **common)

    routes = body.get("routes")
    if not isinstance(routes, list) or not routes or not isinstance(routes[0], dict):
        return replace(base, status="not_found", **common)
    route = routes[0]
    geometry = route.get("geometry")
    coords_raw = geometry.get("coordinates") if isinstance(geometry, dict) else None
    if not isinstance(coords_raw, list) or not coords_raw:
        return base
    coords: list[geo.LonLat] = [(float(c[0]), float(c[1])) for c in coords_raw]
    if len(coords) == 1:
        coords.append(coords[0])
    duration = route.get("duration")
    return repo.RoadRouteRecord(
        origin_id=origin.id,
        destination_id=destination.id,
        status="ok",
        distance_m=geo.polyline_length_m(coords),
        geometry={"type": "LineString", "coordinates": [[lon, lat] for lon, lat in coords]},
        snap_origin_m=snap_o,
        snap_destination_m=snap_d,
        duration_s=float(duration) if isinstance(duration, int | float) else None,
        provider=PROVIDER,
        fetched_at=fetched_at,
    )


def fetch_osrm(
    origin: Point,
    destination: Point,
    *,
    base_url: str,
    timeout_s: float,
    snap_max_m: float,
    transport: httpx.BaseTransport | None = None,
) -> repo.RoadRouteRecord:
    """Один запрос к OSRM. Никогда не бросает: сбой сети и сервиса → ``status = unavailable``."""
    url = osrm_url(base_url, origin, destination)
    try:
        with httpx.Client(timeout=timeout_s, transport=transport, headers={"User-Agent": USER_AGENT}) as client:
            resp = client.get(url, params={"overview": "full", "geometries": "geojson"})
    except httpx.HTTPError as exc:
        log.warning("OSRM недоступен (%s → %s): %s", origin.id, destination.id, exc)
        return _unavailable(origin, destination)
    if resp.status_code >= 500 or resp.status_code == 429:
        log.warning("OSRM ответил %s (%s → %s)", resp.status_code, origin.id, destination.id)
        return _unavailable(origin, destination)
    try:
        body = resp.json()
    except ValueError:
        return _unavailable(origin, destination)
    return _parse(origin, destination, resp.status_code, body, snap_max_m, repo.utc_now())


def fetch_for_settings(
    settings: Settings, origin: Point, destination: Point, transport: httpx.BaseTransport | None = None
) -> repo.RoadRouteRecord:
    return fetch_osrm(
        origin,
        destination,
        base_url=settings.osrm_base_url,
        timeout_s=settings.osrm_timeout_s,
        snap_max_m=settings.road_snap_max_m,
        transport=transport,
    )


# ---------------------------------------------------------------------------
# Запись кэша → модель контракта
# ---------------------------------------------------------------------------


def _provenance(record: repo.RoadRouteRecord, settings: Settings, unavailable_note: str | None = None) -> Provenance:
    as_of = None if record.fetched_at is None else record.fetched_at.date()
    match record.status:
        case "ok":
            return Provenance(
                kind="verified",
                source_id=SOURCE_ID,
                note="Геометрия и длина по дорогам OpenStreetMap (OSRM); длительность OSRM в расчёт не входит",
                as_of=as_of,
            )
        case "not_found":
            return Provenance(
                kind="verified",
                source_id=SOURCE_ID,
                note="OSRM не нашёл маршрут по дорогам OpenStreetMap между точками",
                as_of=as_of,
            )
        case "snap_too_far":
            return Provenance(
                kind="verified",
                source_id=SOURCE_ID,
                note=f"Ближайшая дорога OpenStreetMap дальше {settings.road_snap_max_m:.0f} м от точки",
                as_of=as_of,
            )
        case _:
            return Provenance(
                kind="unknown",
                note=unavailable_note or "Сервис дорожных маршрутов недоступен; маршрут по дорогам неизвестен",
            )


def to_model(
    record: repo.RoadRouteRecord, settings: Settings, *, from_cache: bool, unavailable_note: str | None = None
) -> RoadRoute:
    ok = record.status == "ok"
    return RoadRoute(
        origin_id=record.origin_id,
        destination_id=record.destination_id,
        status=record.status,  # type: ignore[arg-type]  # проверяет модель
        distance_m=record.distance_m if ok else None,
        geometry=LineString.model_validate(record.geometry) if ok and record.geometry else None,
        duration_s=record.duration_s if ok else None,
        snap_origin_m=record.snap_origin_m,
        snap_destination_m=record.snap_destination_m,
        provider=record.provider,
        fetched_at=record.fetched_at,
        from_cache=from_cache,
        provenance=_provenance(record, settings, unavailable_note),
    )


# ---------------------------------------------------------------------------
# Операции
# ---------------------------------------------------------------------------

_MODE_NOTES = {
    "off": "Получение дорожных маршрутов отключено (ROUTING_MODE=off); маршрут по дорогам неизвестен",
    "cache_only": "Маршрута нет в кэше, а запросы к сервису маршрутов отключены (ROUTING_MODE=cache_only)",
}


def get_road_route(
    settings: Settings,
    origin: Point,
    destination: Point,
    *,
    refresh: bool = False,
    transport: httpx.BaseTransport | None = None,
) -> RoadRoute:
    """Маршрут из кэша или OSRM. Никогда не бросает из-за сети: недоступность — ``status = unavailable``.

    ``refresh`` — запросить OSRM, даже если пара есть в кэше; при неудаче кэш не меняется, ответ —
    ``unavailable`` (маршрут API превращает его в 502).
    """
    if settings.routing_mode == "off":
        return to_model(_unavailable(origin, destination), settings, from_cache=False, unavailable_note=_MODE_NOTES["off"])
    if not refresh:
        with connection(settings.db_path) as conn:
            cached = repo.get_road_route(conn, origin.id, destination.id)
        if cached is not None:
            return to_model(cached, settings, from_cache=True)
    if settings.routing_mode == "cache_only":
        return to_model(
            _unavailable(origin, destination), settings, from_cache=False, unavailable_note=_MODE_NOTES["cache_only"]
        )
    record = fetch_for_settings(settings, origin, destination, transport)
    if record.status != "unavailable":
        with connection(settings.db_path) as conn:
            repo.upsert_road_route(conn, record)
    return to_model(record, settings, from_cache=False)


# ---------------------------------------------------------------------------
# Снимок маршрутов в репозитории (seed/road_cache.json)
# ---------------------------------------------------------------------------


def read_snapshot(path: Path = SNAPSHOT_PATH) -> list[repo.RoadRouteRecord]:
    """Записи снимка; файла нет — пустой список."""
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    items: Sequence[dict[str, Any]] = data.get("routes", []) if isinstance(data, dict) else data
    return [repo.RoadRouteRecord.from_json(item) for item in items if item.get("status") != "unavailable"]


def load_snapshot(settings: Settings, path: Path = SNAPSHOT_PATH) -> int:
    """Загрузить снимок в кэш ``INSERT OR IGNORE``: уже полученные маршруты не перезаписываются."""
    try:
        records = read_snapshot(path)
    except (ValueError, KeyError, TypeError) as exc:
        log.warning("Снимок дорожных маршрутов %s не прочитан: %s", path, exc)
        return 0
    if not records:
        log.warning("Снимок дорожных маршрутов %s отсутствует или пуст", path)
        return 0
    with connection(settings.db_path) as conn:
        return repo.insert_road_routes_if_absent(conn, records)
