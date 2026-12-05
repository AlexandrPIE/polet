"""``GET /api/routes/air``, ``GET /api/routes/road`` (ARCHITECTURE §8)."""

from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Query, Request

from app.api.deps import ReferenceDep, SettingsDep
from app.api.errors import error_responses, field_error, upstream_unavailable
from app.data.reference import point_by_id
from app.domain.air_route import build_air_route, waypoints_for
from app.domain.models import AirRoute, Point, Reference, RoadRoute
from app.services import routing

router = APIRouter(prefix="/routes", tags=["routes"])


def get_osrm_transport(request: Request) -> httpx.BaseTransport | None:
    """Транспорт ``httpx`` для OSRM: ``None`` — сеть; тесты кладут ``httpx.MockTransport`` в ``app.state``."""
    return getattr(request.app.state, "osrm_transport", None)


OsrmTransportDep = Annotated[httpx.BaseTransport | None, Depends(get_osrm_transport)]

PointIdQuery = Annotated[str, Query(min_length=1, max_length=64)]


def resolve_pair(reference: Reference, origin_id: str, destination_id: str) -> tuple[Point, Point]:
    """Найти обе точки; неизвестная точка или совпадающие пункты — 422 с путём поля."""
    origin = point_by_id(reference, origin_id)
    if origin is None:
        raise field_error("origin_id", f"Неизвестный пункт отправления: {origin_id}")
    destination = point_by_id(reference, destination_id)
    if destination is None:
        raise field_error("destination_id", f"Неизвестный пункт назначения: {destination_id}")
    if origin.id == destination.id:
        raise field_error("destination_id", "Пункты отправления и назначения должны различаться")
    return origin, destination


@router.get("/air", responses=error_responses(422))
def get_air_route(reference: ReferenceDep, origin_id: PointIdQuery, destination_id: PointIdQuery) -> AirRoute:
    """Модельный воздушный маршрут: линия между точками, длина по гаверсинусу, участки зон без связи."""
    origin, destination = resolve_pair(reference, origin_id, destination_id)
    waypoints = waypoints_for(origin.id, destination.id, reference.defaults.air_waypoints)
    return build_air_route(origin, destination, reference.comm_zones, waypoints)


@router.get("/road", responses=error_responses(422, 501, 502))
def get_road_route(
    reference: ReferenceDep,
    settings: SettingsDep,
    transport: OsrmTransportDep,
    origin_id: PointIdQuery,
    destination_id: PointIdQuery,
    refresh: bool = False,
) -> RoadRoute:
    """Дорожный маршрут из кэша или OSRM либо причина его отсутствия (``status``).

    ``refresh = true`` — запросить OSRM заново; при недоступности сервиса — 502.
    Без ``refresh`` недоступность возвращается как ``status = unavailable`` (200).
    """
    origin, destination = resolve_pair(reference, origin_id, destination_id)
    route = routing.get_road_route(settings, origin, destination, refresh=refresh, transport=transport)
    if refresh and route.status == "unavailable":
        raise upstream_unavailable(
            route.provenance.note or "Сервис дорожных маршрутов недоступен. Попробуйте позже"
        )
    return route
