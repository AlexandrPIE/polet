"""``GET /api/routes/air``, ``GET /api/routes/road`` (ARCHITECTURE §8)."""

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.deps import ReferenceDep
from app.api.errors import error_responses, field_error, not_implemented
from app.data.reference import point_by_id
from app.domain.air_route import build_air_route, waypoints_for
from app.domain.models import AirRoute, Point, Reference, RoadRoute

router = APIRouter(prefix="/routes", tags=["routes"])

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
    origin_id: PointIdQuery,
    destination_id: PointIdQuery,
    refresh: bool = False,
) -> RoadRoute:
    """Дорожный маршрут из кэша или OSRM либо причина его отсутствия (``status``).

    ``refresh = true`` — запросить OSRM заново; при недоступности сервиса — 502.
    Без ``refresh`` недоступность возвращается как ``status = unavailable`` (200).
    """
    resolve_pair(reference, origin_id, destination_id)
    raise not_implemented("T1B")
