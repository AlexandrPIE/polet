"""Получить дорожные маршруты для всех упорядоченных пар точек и записать снимок ``seed/road_cache.json``
(ARCHITECTURE §8, D6). При старте сервера снимок загружается в кэш ``INSERT OR IGNORE``.

Запуск: ``cd backend && .venv/bin/python scripts/refresh_road_cache.py``

- Запросы — только ``httpx`` (у системного Python нет корневых сертификатов), заголовок ``User-Agent: polet-demo``,
  в запросе — только координаты точек.
- Между запросами к публичному OSRM — пауза не меньше 1 с (``--pause``).
- ``unavailable`` в снимок не пишется: при сбое после повторов остаётся прежняя запись снимка, если она была.
- ``OSRM_BASE_URL``, ``OSRM_TIMEOUT_S``, ``ROAD_SNAP_MAX_M`` — из окружения, как у сервера.
"""

import argparse
from datetime import UTC, datetime
import json
from pathlib import Path
import sys
import time

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from app.config import load_settings  # noqa: E402
from app.data.reference import load_reference  # noqa: E402
from app.services import routing  # noqa: E402
from app.storage.repo import RoadRouteRecord  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--output", type=Path, default=routing.SNAPSHOT_PATH)
    parser.add_argument("--pause", type=float, default=1.1, help="пауза между запросами, с (не меньше 1)")
    parser.add_argument("--retries", type=int, default=2, help="повторы при недоступности сервиса")
    args = parser.parse_args()
    pause = max(1.0, args.pause)

    settings = load_settings()
    reference = load_reference()
    previous = {(r.origin_id, r.destination_id): r for r in routing.read_snapshot(args.output)}

    pairs = [(o, d) for o in reference.points for d in reference.points if o.id != d.id]
    records: list[RoadRouteRecord] = []
    failed: list[str] = []
    first = True
    for origin, destination in pairs:
        record = None
        for attempt in range(args.retries + 1):
            if not first:
                time.sleep(pause if attempt == 0 else pause * 3)
            first = False
            record = routing.fetch_for_settings(settings, origin, destination)
            if record.status != "unavailable":
                break
        assert record is not None
        label = f"{origin.id:>9} → {destination.id:<9}"
        if record.status == "unavailable":
            old = previous.get((origin.id, destination.id))
            failed.append(f"{origin.id} → {destination.id}")
            if old is not None:
                records.append(old)
                print(f"{label} unavailable — оставлена прежняя запись снимка ({old.status})")
            else:
                print(f"{label} unavailable — в снимке не будет")
            continue
        records.append(record)
        extra = (
            f"{record.distance_m / 1000:.1f} км"
            if record.status == "ok" and record.distance_m is not None
            else f"привязка {record.snap_origin_m} / {record.snap_destination_m} м"
        )
        print(f"{label} {record.status:<12} {extra}")

    snapshot = {
        "generated_at": datetime.now(UTC).isoformat(),
        "osrm_base_url": settings.osrm_base_url,
        "road_snap_max_m": settings.road_snap_max_m,
        "note": (
            "Снимок дорожных маршрутов OSRM (данные OpenStreetMap, ODbL) для всех упорядоченных пар демо-точек; "
            "загружается в кэш при старте. Обновление: scripts/refresh_road_cache.py"
        ),
        "routes": [r.to_json() for r in records],
    }
    args.output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    counts: dict[str, int] = {}
    for r in records:
        counts[r.status] = counts.get(r.status, 0) + 1
    print(f"\n{args.output}: {len(records)} из {len(pairs)} пар; " + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())))
    if failed:
        print("Не получены (unavailable): " + ", ".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
