"""Соединение с SQLite, создание схемы и служебная таблица ``meta`` (ARCHITECTURE §11).

Репозитории: ``repo.py`` (расчёты, сценарии, симуляции, маршруты), ``requests_repo.py``, ``plans_repo.py``.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
import sqlite3

SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"
SCHEMA_VERSION = 2


def connect(db_path: Path) -> sqlite3.Connection:
    """Новое соединение: ``foreign_keys=ON``, ``journal_mode=WAL``, строки как ``sqlite3.Row``."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


@contextmanager
def connection(db_path: Path) -> Iterator[sqlite3.Connection]:
    """Соединение на одну операцию: коммит при успехе, откат при исключении, затем закрытие."""
    conn = connect(db_path)
    try:
        with conn:
            yield conn
    finally:
        conn.close()


class SchemaVersionError(RuntimeError):
    """Файл БД создан другой версией схемы; миграций нет — файл нужно удалить."""


def _existing_schema_version(conn: sqlite3.Connection) -> str | None:
    has_meta = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").fetchone()
    if not has_meta:
        return None
    row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    return None if row is None else str(row["value"])


def init_db(db_path: Path) -> None:
    """Создать файл и таблицы, если их нет. Идемпотентно.

    Если файл создан другой версией схемы — ``SchemaVersionError`` с просьбой удалить файл (миграций нет, §11).
    """
    with connection(db_path) as conn:
        found = _existing_schema_version(conn)
        if found is not None and found != str(SCHEMA_VERSION):
            raise SchemaVersionError(
                f"База данных {db_path} создана схемой версии {found}, а приложению нужна версия {SCHEMA_VERSION}. "
                f"Миграций нет: остановите сервер, удалите файл {db_path} (и файлы -wal, -shm рядом с ним) "
                "и запустите сервер снова — база и демо-данные будут созданы заново."
            )
        conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))


def get_meta(conn: sqlite3.Connection, key: str) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return None if row is None else str(row["value"])


def set_meta_if_absent(conn: sqlite3.Connection, key: str, value: str) -> str:
    """Записать значение, если ключа ещё нет; вернуть сохранённое значение."""
    conn.execute("INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)", (key, value))
    stored = get_meta(conn, key)
    assert stored is not None
    return stored


def table_names(db_path: Path) -> list[str]:
    with connection(db_path) as conn:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").fetchall()
    return [r["name"] for r in rows]
