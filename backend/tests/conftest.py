from collections.abc import Iterator
from datetime import datetime
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from app.config import SCENARIO_TZ, Settings
from app.data.reference import load_reference
from app.domain.models import Reference
from app.main import create_app


SCENARIO_CLOCK = datetime(2026, 12, 5, 9, 0, tzinfo=SCENARIO_TZ)
"""Часы сценария в тестах задаются явно (ARCHITECTURE §15.2)."""


@pytest.fixture(scope="session")
def reference() -> Reference:
    return load_reference()


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    """Настройки с временной БД — тесты не трогают backend/var/polet.db."""
    return Settings(db_path=tmp_path / "polet-test.db", routing_mode="off", scenario_clock=SCENARIO_CLOCK)


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings)) as c:
        yield c
