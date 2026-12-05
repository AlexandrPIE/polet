"""Загрузка набора модельных сценариев (``data/seed/model_scenarios.json``) и его сборка генератором.

Файл создаёт ``scripts/generate_model_scenarios.py`` (``build_dataset``); тест ``test_ai_dataset.py`` проверяет, что
повторная генерация даёт тот же файл. Набор читается один раз и кэшируется.
"""

from functools import cache
import json
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict

from app.data.reference import SEED_DIR
from app.domain import engine, scenario_dataset
from app.domain.models import ModelScenarioRecord, Reference, ScenarioDatasetInfo, TeamCostRecord

DATASET_PATH = SEED_DIR / "model_scenarios.json"
TEAM_COSTS_PATH = Path(__file__).resolve().parents[3] / "docs" / "inputs" / "team_delivery_costs_synthetic.json"
GENERATOR = "backend/scripts/generate_model_scenarios.py"
DESCRIPTION = (
    "Модельные сценарии доставки дроном: сетка «дрон × погодный сценарий × 6 диапазонов расстояния × 5 долей "
    "грузоподъёмности», расстояние и масса внутри ячейки — random.Random(seed). Каждый сценарий посчитан расчётным "
    "ядром Pilot (формула {formula}) для маршрута база → условная площадка: груз целиком без деления, готов сразу, площадки и "
    "зарядка есть, связь полная. Показатели есть только у сценариев, проходящих проверку модели. "
    "Записи набора команды (team_delivery_costs_synthetic.json) для классов дронов перенесены без изменений, "
    "расстояние переведено в метры. Всё — синтетика, не история полётов и не тарифы предприятия."
)


class ScenarioDataset(BaseModel):
    model_config = ConfigDict(extra="forbid")

    info: ScenarioDatasetInfo
    records: list[ModelScenarioRecord]
    team_records: list[TeamCostRecord]


def build_dataset(reference: Reference, team_raw: dict[str, Any], seed: int = scenario_dataset.SEED) -> ScenarioDataset:
    base = next(p for p in reference.points if p.role == "base")
    drones = [v for v in reference.vehicles if v.mode == "drone"]
    car = next(v for v in reference.vehicles if v.mode == "car")
    heli = next(v for v in reference.vehicles if v.mode == "helicopter")
    presets = [w.weather for w in reference.weather_presets]
    records = scenario_dataset.generate(
        scenario_dataset.GenerationInputs(
            base=base,
            drones=drones,
            car=car,
            helicopter=heli,
            weather=presets,
            near_limit_ratio=reference.defaults.near_limit_ratio,
        ),
        seed,
    )
    team = scenario_dataset.team_records(team_raw)
    info = ScenarioDatasetInfo(
        version=scenario_dataset.DATASET_VERSION,
        seed=seed,
        generated_by=GENERATOR,
        description=DESCRIPTION.format(formula=engine.FORMULA_VERSION),
        records_count=len(records),
        team_records_count=len(team),
        drones=[d.id for d in drones],
        weather_presets=[w.id for w in reference.weather_presets],
        distance_min_m=min(r.route_distance_m for r in records),
        distance_max_m=max(r.route_distance_m for r in records),
        weight_min_kg=min(r.cargo_weight_kg for r in records),
        weight_max_kg=max(r.cargo_weight_kg for r in records),
        provenance=scenario_dataset.RECORD_PROVENANCE,
    )
    return ScenarioDataset(info=info, records=records, team_records=team)


def dump(dataset: ScenarioDataset) -> str:
    """JSON с одной записью на строку — компактно и читаемо в diff."""
    data = dataset.model_dump(mode="json")

    def rows(items: list[Any]) -> str:
        return ",\n".join("  " + json.dumps(item, ensure_ascii=False, separators=(",", ":")) for item in items)

    info = json.dumps(data["info"], ensure_ascii=False, indent=2).replace("\n", "\n ")
    return (
        "{\n"
        f' "info": {info},\n'
        f' "records": [\n{rows(data["records"])}\n ],\n'
        f' "team_records": [\n{rows(data["team_records"])}\n ]\n'
        "}\n"
    )


@cache
def load_dataset(path: Path = DATASET_PATH) -> ScenarioDataset:
    return ScenarioDataset.model_validate_json(path.read_text(encoding="utf-8"))
