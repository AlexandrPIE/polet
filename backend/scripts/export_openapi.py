"""Записать схему OpenAPI в ``backend/openapi.json`` (источник TS-типов frontend).

Запуск: ``cd backend && .venv/bin/python scripts/export_openapi.py``
"""

import json
from pathlib import Path
import sys

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from app.main import create_app  # noqa: E402

OUTPUT = BACKEND_DIR / "openapi.json"


def main() -> None:
    schema = create_app().openapi()
    OUTPUT.write_text(json.dumps(schema, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    paths = schema.get("paths", {})
    operations = sum(len(methods) for methods in paths.values())
    print(f"{OUTPUT}: {len(paths)} путей, {operations} операций, {len(schema['components']['schemas'])} схем")


if __name__ == "__main__":
    main()
