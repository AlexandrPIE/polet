"""Сгенерировать набор модельных сценариев: ``backend/app/data/seed/model_scenarios.json``.

    cd backend && .venv/bin/python scripts/generate_model_scenarios.py

Воспроизводимо: сетка параметров + ``random.Random(SEED)`` (``app/domain/scenario_dataset.py``), каждая запись
посчитана расчётным ядром. Исходный набор команды (``docs/inputs/team_delivery_costs_synthetic.json``) только
читается. Повторный запуск при тех же справочниках даёт тот же файл (проверяет ``tests/test_ai_dataset.py``).
"""

import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.data.reference import load_reference  # noqa: E402
from app.services.scenario_data import DATASET_PATH, TEAM_COSTS_PATH, build_dataset, dump  # noqa: E402


def main() -> None:
    team_raw = json.loads(TEAM_COSTS_PATH.read_text(encoding="utf-8"))
    dataset = build_dataset(load_reference(), team_raw)
    DATASET_PATH.write_text(dump(dataset), encoding="utf-8")
    passed = sum(r.status == "pass" for r in dataset.records)
    print(
        f"{DATASET_PATH}: {len(dataset.records)} модельных сценариев ({passed} проходят проверку), "
        f"{len(dataset.team_records)} записей набора команды"
    )


if __name__ == "__main__":
    main()
