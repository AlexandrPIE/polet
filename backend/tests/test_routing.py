"""Дорожные маршруты (ARCHITECTURE §8): OSRM подменён ``httpx.MockTransport``, сеть не используется."""

from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import httpx
import pytest

from app.config import Settings
from app.data.reference import point_by_id
from app.domain.models import Point, Reference
from app.main import create_app
from app.services import routing
from app.storage import repo
from app.storage.db import connection, init_db
from tests.conftest import SCENARIO_CLOCK
from tests.test_contract import assert_error

Handler = Callable[[httpx.Request], httpx.Response]

ROUTE_COORDS = [[111.772751, 60.358604], [111.770, 60.40], [111.754850, 60.458974]]


def osrm_ok(snap_o: float = 0.0, snap_d: float = 0.0, coords: list[list[float]] | None = None) -> dict[str, Any]:
    return {
        "code": "Ok",
        "routes": [
            {"distance": 14141.5, "duration": 2246.9, "geometry": {"type": "LineString", "coordinates": coords or ROUTE_COORDS}}
        ],
        "waypoints": [{"distance": snap_o, "location": [0, 0]}, {"distance": snap_d, "location": [0, 0]}],
    }


class Recorder:
    """MockTransport, который запоминает запросы."""

    def __init__(self, handler: Handler):
        self.requests: list[httpx.Request] = []
        self._handler = handler
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._handler(request)


def json_handler(body: Any, status: int = 200) -> Handler:
    return lambda _req: httpx.Response(status, json=body)


@pytest.fixture
def live(tmp_path: Path) -> Settings:
    s = Settings(db_path=tmp_path / "routing.db", routing_mode="live", scenario_clock=SCENARIO_CLOCK)
    init_db(s.db_path)
    return s


def pts(reference: Reference, a: str = "base", b: str = "pad-north") -> tuple[Point, Point]:
    origin, destination = point_by_id(reference, a), point_by_id(reference, b)
    assert origin is not None and destination is not None
    return origin, destination


def cached(settings: Settings, a: str = "base", b: str = "pad-north") -> repo.RoadRouteRecord | None:
    with connection(settings.db_path) as conn:
        return repo.get_road_route(conn, a, b)


# ---------------------------------------------------------------------------
# Сервис
# ---------------------------------------------------------------------------


def test_success_is_cached_and_reused(live: Settings, reference: Reference) -> None:
    rec = Recorder(json_handler(osrm_ok()))
    route = routing.get_road_route(live, *pts(reference), transport=rec.transport)
    assert route.status == "ok" and route.from_cache is False
    assert route.geometry is not None and route.geometry.coordinates[0] == (111.772751, 60.358604)
    # D7: длина — по той же геометрии, что рисуется на карте.
    from app.domain.geo import polyline_length_m

    assert route.distance_m == pytest.approx(polyline_length_m([tuple(c) for c in ROUTE_COORDS]))  # type: ignore[misc]
    assert route.duration_s == 2246.9
    assert route.provenance.kind == "verified" and route.provenance.source_id == "osrm-demo"
    assert route.fetched_at is not None

    again = routing.get_road_route(live, *pts(reference), transport=rec.transport)
    assert len(rec.requests) == 1
    assert again.from_cache is True and again.distance_m == pytest.approx(route.distance_m)
    assert again.fetched_at == route.fetched_at


def test_request_carries_only_coordinates(live: Settings, reference: Reference) -> None:
    rec = Recorder(json_handler(osrm_ok()))
    routing.get_road_route(live, *pts(reference), transport=rec.transport)
    req = rec.requests[0]
    assert req.url.path == "/route/v1/driving/111.772751,60.358604;111.754850,60.458974"
    assert dict(req.url.params) == {"overview": "full", "geometries": "geojson"}
    assert req.url.host == "router.project-osrm.org"
    assert req.headers["user-agent"] == "polet-demo"
    assert "cookie" not in req.headers and "authorization" not in req.headers


def test_timeout_is_unavailable_and_not_cached(live: Settings, reference: Reference) -> None:
    def boom(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout", request=req)

    route = routing.get_road_route(live, *pts(reference), transport=httpx.MockTransport(boom))
    assert route.status == "unavailable"
    assert route.distance_m is None and route.geometry is None
    assert route.provenance.kind == "unknown"
    assert cached(live) is None


@pytest.mark.parametrize("status", [500, 502, 503, 429])
def test_server_errors_are_unavailable(live: Settings, reference: Reference, status: int) -> None:
    route = routing.get_road_route(live, *pts(reference), transport=httpx.MockTransport(json_handler({"code": "x"}, status)))
    assert route.status == "unavailable"
    assert cached(live) is None


def test_garbage_body_is_unavailable(live: Settings, reference: Reference) -> None:
    transport = httpx.MockTransport(lambda _r: httpx.Response(200, content=b"<html>"))
    assert routing.get_road_route(live, *pts(reference), transport=transport).status == "unavailable"


def test_far_snap_is_cached(live: Settings, reference: Reference) -> None:
    rec = Recorder(json_handler(osrm_ok(snap_d=9911.8)))
    route = routing.get_road_route(live, *pts(reference, "base", "pad-taiga"), transport=rec.transport)
    assert route.status == "snap_too_far"
    assert route.distance_m is None and route.geometry is None and route.duration_s is None
    assert (route.snap_origin_m, route.snap_destination_m) == (0.0, 9911.8)
    assert "500 м" in (route.provenance.note or "")
    again = routing.get_road_route(live, *pts(reference, "base", "pad-taiga"), transport=rec.transport)
    assert again.status == "snap_too_far" and again.from_cache and len(rec.requests) == 1


def test_snap_threshold_is_inclusive(live: Settings, reference: Reference) -> None:
    rec = Recorder(json_handler(osrm_ok(snap_o=500.0)))
    assert routing.get_road_route(live, *pts(reference), transport=rec.transport).status == "ok"


@pytest.mark.parametrize(("code", "status"), [("NoRoute", "not_found"), ("NoSegment", "snap_too_far")])
def test_osrm_error_codes(live: Settings, reference: Reference, code: str, status: str) -> None:
    rec = Recorder(json_handler({"code": code, "message": "x"}, 400))
    route = routing.get_road_route(live, *pts(reference), transport=rec.transport)
    assert route.status == status
    record = cached(live)
    assert record is not None and record.status == status


def test_refresh_bypasses_cache(live: Settings, reference: Reference) -> None:
    rec = Recorder(json_handler(osrm_ok()))
    routing.get_road_route(live, *pts(reference), transport=rec.transport)
    fresh = routing.get_road_route(live, *pts(reference), refresh=True, transport=rec.transport)
    assert len(rec.requests) == 2 and fresh.from_cache is False


def test_failed_refresh_keeps_cache(live: Settings, reference: Reference) -> None:
    routing.get_road_route(live, *pts(reference), transport=httpx.MockTransport(json_handler(osrm_ok())))
    failed = routing.get_road_route(live, *pts(reference), refresh=True, transport=httpx.MockTransport(json_handler({}, 503)))
    assert failed.status == "unavailable"
    record = cached(live)
    assert record is not None and record.status == "ok"


def test_cache_only_and_off_never_call_network(tmp_path: Path, reference: Reference) -> None:
    rec = Recorder(json_handler(osrm_ok()))
    for mode in ("cache_only", "off"):
        s = Settings(db_path=tmp_path / f"{mode}.db", routing_mode=mode, scenario_clock=SCENARIO_CLOCK)  # type: ignore[arg-type]
        init_db(s.db_path)
        route = routing.get_road_route(s, *pts(reference), transport=rec.transport)
        assert route.status == "unavailable" and "ROUTING_MODE" in (route.provenance.note or "")
    assert rec.requests == []


def test_cache_only_reads_cache_off_ignores_it(tmp_path: Path, reference: Reference) -> None:
    db = tmp_path / "x.db"
    init_db(db)
    routing.load_snapshot(Settings(db_path=db))
    cache_only = Settings(db_path=db, routing_mode="cache_only")
    assert routing.get_road_route(cache_only, *pts(reference)).status == "ok"
    off = Settings(db_path=db, routing_mode="off")
    assert routing.get_road_route(off, *pts(reference)).status == "unavailable"


# ---------------------------------------------------------------------------
# Снимок
# ---------------------------------------------------------------------------


def test_snapshot_has_all_pairs(reference: Reference) -> None:
    records = routing.read_snapshot()
    pairs = {(r.origin_id, r.destination_id) for r in records}
    expected = {(a.id, b.id) for a in reference.points for b in reference.points if a.id != b.id}
    assert pairs == expected and len(records) == 42
    for r in records:
        if "pad-taiga" in (r.origin_id, r.destination_id):
            assert r.status == "snap_too_far", r
            assert max(r.snap_origin_m or 0, r.snap_destination_m or 0) > 500
        else:
            assert r.status == "ok", r
            assert r.geometry is not None and r.distance_m and r.fetched_at is not None
    north = next(r for r in records if (r.origin_id, r.destination_id) == ("base", "pad-north"))
    assert north.distance_m is not None and round(north.distance_m / 1000, 1) == 14.1


def test_snapshot_load_is_insert_or_ignore(live: Settings, reference: Reference) -> None:
    # Свежий маршрут, полученный до загрузки снимка, снимком не перезаписывается.
    routing.get_road_route(live, *pts(reference), transport=httpx.MockTransport(json_handler(osrm_ok())))
    before = cached(live)
    inserted = routing.load_snapshot(live)
    assert inserted == 41
    assert routing.load_snapshot(live) == 0
    after = cached(live)
    assert before is not None and after is not None and after.distance_m == before.distance_m
    with connection(live.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM road_routes").fetchone()[0] == 42


def test_missing_snapshot_is_tolerated(live: Settings, tmp_path: Path) -> None:
    assert routing.load_snapshot(live, tmp_path / "nope.json") == 0
    bad = tmp_path / "bad.json"
    bad.write_text("{", encoding="utf-8")
    assert routing.load_snapshot(live, bad) == 0


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------


def road(client: TestClient, dest: str, **params: Any) -> Any:
    return client.get("/api/routes/road", params={"origin_id": "base", "destination_id": dest, **params})


def test_api_from_snapshot(tmp_path: Path) -> None:
    s = Settings(db_path=tmp_path / "api.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)
    with TestClient(create_app(s)) as client:
        resp = road(client, "pad-north")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["status"] == "ok" and body["from_cache"] is True
        assert round(body["distance_m"] / 1000, 1) == 14.1
        assert body["geometry"]["type"] == "LineString"
        assert body["provenance"]["kind"] == "verified"
        taiga = road(client, "pad-taiga").json()
        assert taiga["status"] == "snap_too_far" and taiga["distance_m"] is None and taiga["geometry"] is None
        assert taiga["snap_destination_m"] > 9000


def test_api_live_with_mock_and_refresh_502(tmp_path: Path) -> None:
    s = Settings(db_path=tmp_path / "api.db", routing_mode="live", scenario_clock=SCENARIO_CLOCK)
    app = create_app(s)
    rec = Recorder(json_handler({"code": "x"}, 503))
    app.state.osrm_transport = rec.transport
    with TestClient(app) as client:
        # Из снимка: сеть не нужна.
        assert road(client, "pad-north").json()["from_cache"] is True
        # Явное обновление при недоступном сервисе — 502 в едином формате, кэш цел.
        err = assert_error(road(client, "pad-north", refresh=True), 502, "upstream_unavailable")
        assert "недоступ" in err["message"]
        assert road(client, "pad-north").json()["status"] == "ok"
        rec._handler = json_handler(osrm_ok())
        fresh = road(client, "pad-north", refresh=True).json()
        assert fresh["status"] == "ok" and fresh["from_cache"] is False
    assert len(rec.requests) == 2


def test_api_off_mode(client: TestClient) -> None:
    body = road(client, "pad-north").json()
    assert body["status"] == "unavailable" and body["from_cache"] is False
    assert_error(road(client, "pad-north", refresh=True), 502, "upstream_unavailable")


def test_api_validation(client: TestClient) -> None:
    err = assert_error(client.get("/api/routes/road", params={"origin_id": "base", "destination_id": "base"}), 422, "validation_error")
    assert err["fields"][0]["path"] == "destination_id"
    err = assert_error(client.get("/api/routes/road", params={"origin_id": "mars", "destination_id": "base"}), 422, "validation_error")
    assert err["fields"][0]["path"] == "origin_id"
