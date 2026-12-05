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
| DEEPSEEK_BASE_URL    | https://api.deepseek.com (OpenAI-совместимый API) |
| DEEPSEEK_API_KEY     | не задано — ключ платформы DeepSeek             |
| DEEPSEEK_MODEL       | deepseek-chat                                   |
| DEEPSEEK_TIMEOUT_S   | 60                                              |
| DEEPSEEK_RESPONSE_FORMAT | json_object (json_object | none)            |

``SCENARIO_CLOCK`` — момент ISO 8601 со смещением, например ``2026-12-05T09:00:00+09:00``;
переопределяет часы сценария, записанные в БД. Тесты задают его явно (``Settings.scenario_clock``).

Переменные ``DEEPSEEK_*`` читаются из окружения процесса и из файла ``backend/.env.local`` (он не попадает в git;
образец — ``backend/.env.example``). Значения из окружения процесса важнее файла. Обязателен только ключ; адрес и модель
по умолчанию — официальный API DeepSeek. Ключ ``DEEPSEEK_API_KEY``
не выводится в ``repr`` настроек, логи и ответы API.
"""

from dataclasses import dataclass, field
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

ENV_LOCAL_PATH = BACKEND_DIR / ".env.local"
"""Локальные настройки владельца (ключ провайдера модели). Вне git."""

RoutingMode = Literal["live", "cache_only", "off"]
DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com"
DEFAULT_DEEPSEEK_MODEL = "deepseek-chat"
DEFAULT_DEEPSEEK_TIMEOUT_S = 60.0
DeepSeekResponseFormat = Literal["json_object", "none"]
_DEEPSEEK_RESPONSE_FORMATS: tuple[DeepSeekResponseFormat, ...] = ("json_object", "none")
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
    deepseek_base_url: str | None = None
    """Адрес OpenAI-совместимого API провайдера модели (без ``/chat/completions``)."""
    deepseek_api_key: str | None = field(default=None, repr=False)
    """Ключ провайдера. Никогда не попадает в repr, логи и ответы."""
    deepseek_model: str | None = None
    deepseek_timeout_s: float = DEFAULT_DEEPSEEK_TIMEOUT_S
    deepseek_response_format: DeepSeekResponseFormat = "json_object"
    """``json_object`` — просить у провайдера JSON-режим (``response_format``); ``none`` — только инструкцией."""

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


def read_env_file(path: Path) -> dict[str, str]:
    """Простой разбор файла ``KEY=VALUE`` (комментарии ``#``, необязательные кавычки). Нет файла — пусто."""
    if not path.is_file():
        return {}
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key:
            out[key] = value
    return out


def _deepseek_env(name: str, file_env: dict[str, str]) -> str | None:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        raw = file_env.get(name)
    raw = (raw or "").strip()
    return raw or None


def load_settings(env_file: Path = ENV_LOCAL_PATH) -> Settings:
    file_env = read_env_file(env_file)
    timeout_raw = _deepseek_env("DEEPSEEK_TIMEOUT_S", file_env)
    try:
        deepseek_timeout_s = float(timeout_raw) if timeout_raw else DEFAULT_DEEPSEEK_TIMEOUT_S
    except ValueError as exc:
        raise ValueError(f"DEEPSEEK_TIMEOUT_S должен быть числом, получено {timeout_raw!r}") from exc
    if deepseek_timeout_s <= 0:
        raise ValueError("DEEPSEEK_TIMEOUT_S должен быть больше нуля")
    response_format = _deepseek_env("DEEPSEEK_RESPONSE_FORMAT", file_env) or "json_object"
    if response_format not in _DEEPSEEK_RESPONSE_FORMATS:
        raise ValueError(
            f"DEEPSEEK_RESPONSE_FORMAT должен быть одним из {', '.join(_DEEPSEEK_RESPONSE_FORMATS)}, получено {response_format!r}"
        )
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
        deepseek_base_url=_deepseek_env("DEEPSEEK_BASE_URL", file_env) or DEFAULT_DEEPSEEK_BASE_URL,
        deepseek_api_key=_deepseek_env("DEEPSEEK_API_KEY", file_env),
        deepseek_model=_deepseek_env("DEEPSEEK_MODEL", file_env) or DEFAULT_DEEPSEEK_MODEL,
        deepseek_timeout_s=deepseek_timeout_s,
        deepseek_response_format=cast(DeepSeekResponseFormat, response_format),
    )
