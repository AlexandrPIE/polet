"""Настройки из переменных окружения.

| Переменная       | По умолчанию                                  |
|------------------|-----------------------------------------------|
| DB_PATH          | backend/var/polet.db                          |
| CORS_ORIGINS     | http://localhost:5173,http://127.0.0.1:5173   |
| OSRM_BASE_URL    | https://router.project-osrm.org               |
| OSRM_TIMEOUT_S   | 6                                             |
| ROAD_SNAP_MAX_M  | 500                                           |
| ROUTING_MODE     | live (live | cache_only | off)                |
| SCENARIO_CLOCK   | не задано — часы сценария из БД (§15.2)       |

``SCENARIO_CLOCK`` — момент ISO 8601 со смещением, например ``2026-12-05T09:00:00+09:00``;
переопределяет часы сценария, записанные в БД. Тесты задают его явно (``Settings.scenario_clock``).
"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from typing import Literal, cast

BACKEND_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = BACKEND_DIR / "var" / "polet.db"
DEFAULT_CORS_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")

SCENARIO_UTC_OFFSET_MIN = 540
"""Смещение сценария от UTC: +09:00 (якутское время, без перехода на летнее). ``zoneinfo`` не используется."""
SCENARIO_TZ = timezone(timedelta(minutes=SCENARIO_UTC_OFFSET_MIN))
SCENARIO_CLOCK_HOUR = 9
"""Часы сценария при создании БД: дата создания по местному времени, 09:00:00+09:00."""

RoutingMode = Literal["live", "cache_only", "off"]
_ROUTING_MODES: tuple[RoutingMode, ...] = ("live", "cache_only", "off")


@dataclass(frozen=True)
class Settings:
    db_path: Path = DEFAULT_DB_PATH
    cors_origins: tuple[str, ...] = DEFAULT_CORS_ORIGINS
    osrm_base_url: str = "https://router.project-osrm.org"
    osrm_timeout_s: float = 6.0
    road_snap_max_m: float = 500.0
    routing_mode: RoutingMode = "live"
    scenario_clock: datetime | None = None
    """Переопределение часов сценария (aware, приводится к +09:00); ``None`` — часы из БД."""

    def __post_init__(self) -> None:
        if self.scenario_clock is not None:
            object.__setattr__(self, "scenario_clock", parse_scenario_clock(self.scenario_clock, "scenario_clock"))


def parse_scenario_clock(value: str | datetime, name: str = "SCENARIO_CLOCK") -> datetime:
    """Строка ISO 8601 или ``datetime`` со смещением → момент со смещением сценария ``+09:00``."""
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.strip())
        except ValueError as exc:
            raise ValueError(f"{name}: ожидается момент ISO 8601, например 2026-12-05T09:00:00+09:00, получено {value!r}") from exc
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError(f"{name}: укажите смещение часового пояса, например 2026-12-05T09:00:00+09:00")
    return value.astimezone(SCENARIO_TZ)


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return float(raw)
    except ValueError as exc:
        raise ValueError(f"Переменная окружения {name} должна быть числом, получено {raw!r}") from exc


def load_settings() -> Settings:
    db_raw = os.environ.get("DB_PATH", "").strip()
    cors_raw = os.environ.get("CORS_ORIGINS", "").strip()
    mode = os.environ.get("ROUTING_MODE", "live").strip() or "live"
    if mode not in _ROUTING_MODES:
        raise ValueError(f"ROUTING_MODE должен быть одним из {', '.join(_ROUTING_MODES)}, получено {mode!r}")
    clock_raw = os.environ.get("SCENARIO_CLOCK", "").strip()
    return Settings(
        db_path=Path(db_raw).expanduser().resolve() if db_raw else DEFAULT_DB_PATH,
        cors_origins=tuple(o.strip() for o in cors_raw.split(",") if o.strip()) if cors_raw else DEFAULT_CORS_ORIGINS,
        osrm_base_url=os.environ.get("OSRM_BASE_URL", "").strip() or "https://router.project-osrm.org",
        osrm_timeout_s=_env_float("OSRM_TIMEOUT_S", 6.0),
        road_snap_max_m=_env_float("ROAD_SNAP_MAX_M", 500.0),
        routing_mode=cast(RoutingMode, mode),
        scenario_clock=parse_scenario_clock(clock_raw) if clock_raw else None,
    )
