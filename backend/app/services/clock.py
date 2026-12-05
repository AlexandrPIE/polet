"""Часы сценария (ARCHITECTURE §15.2, D19).

При первом создании БД в ``meta.scenario_clock`` записывается момент «дата создания по местному времени,
09:00:00+09:00» (или ``SCENARIO_CLOCK``, если он задан при создании). Дальше значение не меняется: часы стоят.
``SCENARIO_CLOCK`` (``Settings.scenario_clock``) переопределяет сохранённое значение при чтении.
От часов считаются отметка срока в очереди, время создания новой заявки и старт плана по умолчанию.
"""

from datetime import UTC, date, datetime, time
import sqlite3

from app.config import SCENARIO_CLOCK_HOUR, SCENARIO_TZ, SCENARIO_UTC_OFFSET_MIN, Settings
from app.domain.models import Clock
from app.storage.db import connection, get_meta, set_meta_if_absent

META_KEY = "scenario_clock"
LABEL = "Часы сценария · модельное время"


def default_clock(today: date | None = None) -> datetime:
    """09:00:00+09:00 указанной даты (по умолчанию — сегодня по местному времени сценария)."""
    day = today or datetime.now(SCENARIO_TZ).date()
    return datetime.combine(day, time(SCENARIO_CLOCK_HOUR), tzinfo=SCENARIO_TZ)


def ensure_clock(conn: sqlite3.Connection, override: datetime | None, today: date | None = None) -> datetime:
    """Записать часы в ``meta``, если их ещё нет; вернуть действующие часы (с учётом переопределения)."""
    initial = override or default_clock(today)
    stored = set_meta_if_absent(conn, META_KEY, initial.isoformat())
    return override or datetime.fromisoformat(stored).astimezone(SCENARIO_TZ)


def reset_clock(conn: sqlite3.Connection, override: datetime | None, today: date | None = None) -> datetime:
    """Сброс демо (§15.11): записать в ``meta`` 09:00 текущей даты; вернуть действующие часы."""
    conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", (META_KEY, default_clock(today).isoformat()))
    return read_clock(conn, override)


def read_clock(conn: sqlite3.Connection, override: datetime | None) -> datetime:
    """Действующие часы: переопределение или значение из ``meta`` (записывается при отсутствии)."""
    if override is not None:
        return override
    stored = get_meta(conn, META_KEY)
    if stored is None:
        return ensure_clock(conn, None)
    return datetime.fromisoformat(stored).astimezone(SCENARIO_TZ)


def now_at(settings: Settings) -> datetime:
    with connection(settings.db_path) as conn:
        return read_clock(conn, settings.scenario_clock)


def to_model(now: datetime) -> Clock:
    return Clock(now_at=now, utc_offset_min=SCENARIO_UTC_OFFSET_MIN, fixed=True, label=LABEL)


def get_clock(settings: Settings) -> Clock:
    return to_model(now_at(settings))


def wall_now() -> datetime:
    """Настенное время со смещением сценария — для ``updated_at`` заявок и служебных моментов планов."""
    return datetime.now(UTC).astimezone(SCENARIO_TZ).replace(microsecond=0)
