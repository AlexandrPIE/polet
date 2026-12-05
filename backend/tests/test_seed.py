"""Сиды при старте (ARCHITECTURE §5.5, §9, §11): демо-расчёт, снимок маршрутов, заявки — идемпотентно."""

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.config import Settings
from app.data.reference import ReferenceDataError
from app.domain import engine
from app.domain.models import Reference
from app.main import create_app
from app.services import orders as orders_service
from app.services.resolve import air_route_for, default_infrastructure, resolve_points
from app.storage.db import connection
from tests.conftest import SCENARIO_CLOCK
from tests.test_api import EngineSpy
from tests.test_models import demo_inputs


@pytest.fixture
def db_settings(tmp_path: Path) -> Settings:
    return Settings(db_path=tmp_path / "seed.db", routing_mode="cache_only", scenario_clock=SCENARIO_CLOCK)


def counts(settings: Settings) -> dict[str, int]:
    with connection(settings.db_path) as conn:
        return {
            t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
            for t in ("orders", "scenarios", "requests", "road_routes")
        }


def demo_row(client: TestClient) -> dict[str, Any]:
    demos = [o for o in client.get("/api/orders").json() if o["is_demo"]]
    assert len(demos) == 1
    return demos[0]


def test_double_start_creates_no_duplicates(monkeypatch: pytest.MonkeyPatch, db_settings: Settings) -> None:
    monkeypatch.setattr(engine, "calculate", EngineSpy())
    with TestClient(create_app(db_settings)) as c:
        demo = demo_row(c)
        user = c.post("/api/orders", json={"draft": {"origin_id": "base"}, "title": "Мой расчёт"}).json()
    first = counts(db_settings)
    assert first == {"orders": 2, "scenarios": 2, "requests": 4, "road_routes": 42}
    with TestClient(create_app(db_settings)) as c:
        assert demo_row(c)["id"] == demo["id"]
        mine = c.get(f"/api/orders/{user['id']}").json()
        assert mine["title"] == "Мой расчёт" and mine["scenarios"] == user["scenarios"]
    assert counts(db_settings) == first


def test_demo_order_is_calculated_on_start(monkeypatch: pytest.MonkeyPatch, db_settings: Settings) -> None:
    spy = EngineSpy()
    monkeypatch.setattr(engine, "calculate", spy)
    with TestClient(create_app(db_settings)) as c:
        assert len(spy.calls) == 1  # расчёт выполнен при старте, не при чтении
        row = demo_row(c)
        assert row["status"] == "calculated" and row["last_calculation"] is not None
        assert (row["origin_id"], row["destination_id"]) == ("base", "pad-north")
        assert row["title"].startswith("Демо-расчёт")
        detail = c.get(f"/api/orders/{row['id']}").json()
        [base] = detail["scenarios"]
        assert base["result_matches_inputs"] is True
        resolved = base["result"]["resolved"]
        assert resolved["road_route"]["status"] == "ok"
        # Грузы демо — синтетический пример, а не ввод пользователя.
        assert resolved["provenance_map"]["forward.weight_kg"]["kind"] == "synthetic"
        assert len(spy.calls) == 1
    with TestClient(create_app(db_settings)):
        assert len(spy.calls) == 1  # уже рассчитан — повторно не считается


def test_demo_stays_draft_when_engine_fails_then_recovers(monkeypatch: pytest.MonkeyPatch, db_settings: Settings) -> None:
    spy = EngineSpy()
    spy.fail = True
    monkeypatch.setattr(engine, "calculate", spy)
    with TestClient(create_app(db_settings)) as c:
        assert c.get("/api/health").status_code == 200  # сервер стартовал
        row = demo_row(c)
        assert row["status"] == "draft" and row["last_calculation"] is None
        # Ядро «починили» без перезапуска — досчитывается при первом обращении.
        spy.fail = False
        row = demo_row(c)
        assert row["status"] == "calculated"
    assert counts(db_settings)["orders"] == 1


def test_demo_recovers_on_next_start(monkeypatch: pytest.MonkeyPatch, db_settings: Settings) -> None:
    def crash(_: Any) -> Any:
        raise RuntimeError("сбой ядра")

    monkeypatch.setattr(engine, "calculate", crash)
    with TestClient(create_app(db_settings)) as c:
        assert demo_row(c)["status"] == "draft"
    monkeypatch.setattr(engine, "calculate", EngineSpy())
    with TestClient(create_app(db_settings)) as c:
        assert demo_row(c)["status"] == "calculated"


def test_user_changes_to_demo_survive_restart(monkeypatch: pytest.MonkeyPatch, db_settings: Settings, reference: Reference) -> None:
    monkeypatch.setattr(engine, "calculate", EngineSpy())
    with TestClient(create_app(db_settings)) as c:
        demo = demo_row(c)
        draft = demo_inputs(reference)
        draft["forward"]["weight_kg"] = 12
        c.put(f"/api/orders/{demo['id']}", json={"title": "Демо (изменено)", "draft": draft})
    with TestClient(create_app(db_settings)) as c:
        detail = c.get(f"/api/orders/{demo['id']}").json()
        assert detail["title"] == "Демо (изменено)"
        assert detail["scenarios"][0]["inputs"]["forward"]["weight_kg"] == 12
        assert detail["scenarios"][0]["result_matches_inputs"] is False


def test_demo_file_matches_reference(reference: Reference) -> None:
    """demo_order.json (§5.5): base → pad-north, drone-30, 6 кг / 2 шт делимый, проба 3 кг через 40 мин, срок 2 ч,
    погода favorable; инфраструктура — из точек, ставка — по умолчанию."""
    demo = orders_service.load_demo_order(reference)
    i = demo.inputs
    assert demo.seed_key == "demo-1"
    assert (i.origin_id, i.destination_id, i.drone_id) == ("base", "pad-north", reference.defaults.drone_id)
    assert (i.forward.name, i.forward.weight_kg, i.forward.units, i.forward.divisible) == ("Датчики и комплектующие", 6, 2, True)
    assert i.return_cargo is not None
    assert (i.return_cargo.name, i.return_cargo.weight_kg, i.return_cargo.units, i.return_cargo.ready_after_min) == ("Проба нефти", 3, 1, 40)
    assert i.deadline_h == reference.defaults.deadline_h == 2
    favorable = next(p for p in reference.weather_presets if p.id == "favorable")
    assert i.weather == favorable.weather
    origin, destination = resolve_points(reference, i.origin_id, i.destination_id)
    assert i.infrastructure == default_infrastructure(origin, destination, air_route_for(reference, origin, destination))
    # Демо-расчёт хранит свою ставку (10 000 ₽/мин); у нового расчёта по умолчанию — 180 ₽/мин.
    assert i.downtime_applies is True and i.downtime_rate_rub_per_min == 10000
    assert i.model_dump(mode="json") == demo_inputs(reference)


def test_broken_demo_file_stops_startup(tmp_path: Path, reference: Reference) -> None:
    bad = tmp_path / "demo.json"
    bad.write_text('{"seed_key": "demo-1", "title": "x", "inputs": {"origin_id": "base"}}', encoding="utf-8")
    with pytest.raises(ReferenceDataError, match="demo.json"):
        orders_service.load_demo_order(reference, bad)
    with pytest.raises(ReferenceDataError, match="Не найден"):
        orders_service.load_demo_order(reference, tmp_path / "missing.json")
