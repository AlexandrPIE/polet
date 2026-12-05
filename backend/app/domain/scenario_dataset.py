"""Набор модельных сценариев доставки дроном и прозрачный поиск похожих (ARCHITECTURE §17.2, §17.3).

**Генерация** (``generate``) — воспроизводимая: сетка «дрон × погодный сценарий × диапазон расстояния × доля
грузоподъёмности», внутри ячейки расстояние и масса выбираются ``random.Random(SEED)``. Каждая запись считается
тем же расчётным ядром (``engine.calculate``), что и расчёт в интерфейсе: база снабжения → условная площадка, груз
целиком без деления, готов сразу, площадки и зарядка есть, связь полная, автомобиль не рассчитывается. Длина плеча
задаётся напрямую (геометрия не нужна: в ядре от неё зависит только проверка связи). Записи — модельные сценарии,
не история полётов.

**Набор команды** (``team_records``) — записи ``docs/inputs/team_delivery_costs_synthetic.json`` для классов
«Грузовой БПЛА (до 30 кг)» и «Тяжелый БПЛА (до 50 кг)»: исходные поля без изменений, расстояние переведено в метры.

**Поиск** (``retrieve``) — ближайшие записи того же дрона по признакам: расстояние маршрута, масса груза, погода
(совпадение сценария или близость значений ветра, температуры, видимости, осадков). Средние считаются только по
сценариям, проходящим проверку модели (у остальных показателей нет, D12).

Модуль без ввода-вывода: файлы читает и пишет ``services/scenario_data.py`` и ``scripts/generate_model_scenarios.py``.
"""

from collections.abc import Sequence
from dataclasses import dataclass
import math
import random
from statistics import fmean

from app import units
from app.domain import engine
from app.domain.models import (
    AirRoute,
    EstimateAverages,
    EstimateMatch,
    EstimateRetrieval,
    Infrastructure,
    LegCargo,
    LineString,
    ModelScenarioRecord,
    Point,
    Provenance,
    ResolvedParams,
    ResolvedVehicles,
    RoadRoute,
    ScenarioConditions,
    ScenarioDrone,
    ScenarioParams,
    TeamCostRecord,
    Vehicle,
    VehicleOverrides,
    Weather,
)

SEED = 20261205
DATASET_VERSION = "1"
SOURCE_ID = "pilot-model-scenarios"

DISTANCE_BANDS_KM: tuple[tuple[float, float], ...] = ((2, 6), (6, 12), (12, 20), (20, 30), (30, 45), (45, 70))
"""Диапазоны длины плеча; в каждом — одно расстояние, выбранное генератором."""
PAYLOAD_SHARES: tuple[tuple[float, float], ...] = ((0.05, 0.15), (0.25, 0.45), (0.55, 0.8), (0.85, 1.0), (1.05, 1.25))
"""Доли грузоподъёмности; последняя — перегруз (сценарий не проходит проверку — так и записывается)."""

TEAM_DRONE_CLASSES = {"Грузовой БПЛА (до 30 кг)": "drone-30", "Тяжелый БПЛА (до 50 кг)": "drone-50"}

RECORD_PROVENANCE = Provenance(
    kind="synthetic",
    source_id=SOURCE_ID,
    note="Модельный сценарий: вход сгенерирован, результат посчитан расчётным ядром Pilot. Не фактический полёт",
)
TEAM_PROVENANCE = Provenance(
    kind="synthetic",
    source_id="team-costs-synthetic",
    note="Синтетическая запись набора команды: только класс аппарата, расстояние и стоимость; не тариф предприятия",
)

_PRECIPITATION_RANK = {"none": 0, "light": 1, "heavy": 2}

# ---------------------------------------------------------------------------
# Генерация
# ---------------------------------------------------------------------------


def _scenario_point(base: Point) -> Point:
    """Условная площадка сценария: у неё есть площадка посадки и зарядка; положение не используется."""
    return base.model_copy(update={"id": "scenario-site", "name": "Условная площадка сценария", "role": "site"})


def _air_route(origin: Point, destination: Point, distance_m: float) -> AirRoute:
    return AirRoute(
        origin_id=origin.id,
        destination_id=destination.id,
        geometry=LineString(type="LineString", coordinates=[(origin.lon, origin.lat), (origin.lon, origin.lat + 0.01)]),
        distance_m=distance_m,
        comm_segments=[],
        default_connectivity="full",
        provenance=RECORD_PROVENANCE,
    )


def _no_road(origin: Point, destination: Point) -> RoadRoute:
    return RoadRoute(
        origin_id=origin.id,
        destination_id=destination.id,
        status="not_found",
        distance_m=None,
        geometry=None,
        duration_s=None,
        snap_origin_m=None,
        snap_destination_m=None,
        provider="not_used",
        fetched_at=None,
        from_cache=False,
        provenance=Provenance(kind="unknown", note="Автомобиль в модельном сценарии не рассчитывается"),
    )


INFRASTRUCTURE = Infrastructure(
    pad_origin="yes", pad_destination="yes", charging_base="yes", charging_site="yes", connectivity="full"
)


@dataclass(frozen=True)
class GenerationInputs:
    base: Point
    drones: Sequence[Vehicle]
    car: Vehicle
    helicopter: Vehicle
    weather: Sequence[Weather]
    near_limit_ratio: float


def _record(inputs: GenerationInputs, index: int, drone: Vehicle, weather: Weather, distance_m: float, weight_kg: float) -> ModelScenarioRecord:
    origin = inputs.base
    destination = _scenario_point(origin)
    resolved = ResolvedParams(
        origin=origin,
        destination=destination,
        scenario=ScenarioParams(
            drone_id=drone.id,
            weather=weather,
            infrastructure=INFRASTRUCTURE,
            vehicle_overrides=VehicleOverrides(drone=None, car=None, helicopter=None),
        ),
        vehicles=ResolvedVehicles(drone=drone, car=inputs.car, helicopter=inputs.helicopter),
        forward=LegCargo(
            request_id=None, name="Груз сценария", units=1, weight_kg=weight_kg, divisible=False, ready_s=0, deadline_s=None
        ),
        return_cargo=None,
        downtime_applies=False,
        downtime_rate_rub_per_min=None,
        air_route=_air_route(origin, destination, distance_m),
        road_route=_no_road(origin, destination),
        near_limit_ratio=inputs.near_limit_ratio,
        provenance_map={},
    )
    result = engine.calculate(resolved).vehicles.drone
    assert drone.range_km is not None and drone.reserve_factor is not None
    passed = result.status == "pass"
    return ModelScenarioRecord(
        id=f"MS-{index:04d}",
        provenance=RECORD_PROVENANCE,
        synthetic=True,
        drone=ScenarioDrone(
            id=drone.id,
            name=drone.name,
            payload_kg=drone.payload_kg,
            speed_kmh=drone.speed_kmh,
            range_km=drone.range_km,
            reserve_factor=drone.reserve_factor,
        ),
        route_distance_m=distance_m,
        cargo_weight_kg=weight_kg,
        weather=weather,
        status=result.status,
        finding_codes=sorted({f.code for f in result.findings if f.severity in ("fail", "insufficient")}),
        model_delivery_duration_s=result.last_forward_delivery_s if passed else None,
        model_cycle_duration_s=result.completed_s if passed else None,
        model_cost_rub=result.cost_total_rub if passed else None,
        model_usable_range_m=result.usable_range_m,
        conditions=ScenarioConditions(
            formula_version=engine.FORMULA_VERSION,
            infrastructure=INFRASTRUCTURE,
            cargo_units=1,
            ready_after_s=0,
            road_route="not_used",
            note=(
                "База → условная площадка; площадки посадки и зарядка есть, связь полная; груз целиком, без деления, готов сразу; "
                "показатели — только если сценарий проходит проверку модели"
            ),
        ),
    )


def generate(inputs: GenerationInputs, seed: int = SEED) -> list[ModelScenarioRecord]:
    """Все записи набора в детерминированном порядке. Одинаковый ``seed`` и справочник → одинаковый набор."""
    rng = random.Random(seed)
    records: list[ModelScenarioRecord] = []
    for drone in inputs.drones:
        for weather in inputs.weather:
            for lo_km, hi_km in DISTANCE_BANDS_KM:
                distance_m = round(units.km_to_m(rng.uniform(lo_km, hi_km)), 0)
                for lo, hi in PAYLOAD_SHARES:
                    weight_kg = round(drone.payload_kg * rng.uniform(lo, hi), 1)
                    weight_kg = max(weight_kg, 0.1)
                    records.append(_record(inputs, len(records) + 1, drone, weather, distance_m, weight_kg))
    return records


def team_records(raw: dict[str, object]) -> list[TeamCostRecord]:
    """Записи набора команды для классов дронов (номер записи в файле — с 1)."""
    items = raw.get("records")
    if not isinstance(items, list):
        return []
    out: list[TeamCostRecord] = []
    for number, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            continue
        drone_id = TEAM_DRONE_CLASSES.get(str(item.get("transport_type")))
        if drone_id is None:
            continue
        out.append(
            TeamCostRecord(
                id=f"team-costs#{number}",
                provenance=TEAM_PROVENANCE,
                synthetic=True,
                transport_type=str(item["transport_type"]),
                drone_id=drone_id,
                distance_m=units.km_to_m(float(item["distance_km"])),
                cost_rub=float(item["cost_rub"]),
            )
        )
    return out


# ---------------------------------------------------------------------------
# Поиск
# ---------------------------------------------------------------------------

FEATURES = [
    "drone_id — тот же дрон (обязательно)",
    "route_distance_m — длина маршрута, шкала 10 км",
    "cargo_weight_kg — масса груза, шкала — грузоподъёмность дрона",
    "weather — тот же погодный сценарий или близость ветра, температуры, видимости и осадков",
]
DISTANCE_SCALE_M = 10_000.0
TOP_K = 5
TEAM_TOP_K = 3
MIN_VALUE_RECORDS = 3


def _weather_gap(a: Weather, b: Weather) -> float:
    if a.preset == b.preset and a.preset != "custom":
        return 0.0
    return (
        abs(a.wind_ms - b.wind_ms) / 10
        + abs(a.temperature_c - b.temperature_c) / 30
        + abs(a.visibility_m - b.visibility_m) / 10_000
        + abs(_PRECIPITATION_RANK[a.precipitation] - _PRECIPITATION_RANK[b.precipitation]) / 2
    ) / 4 + 0.25


def _same_weather(a: Weather, b: Weather) -> bool:
    return (a.temperature_c, a.wind_ms, a.precipitation, a.visibility_m) == (
        b.temperature_c,
        b.wind_ms,
        b.precipitation,
        b.visibility_m,
    )


def _mean(values: Sequence[float | None]) -> float | None:
    present = [v for v in values if v is not None]
    return fmean(present) if present else None


def retrieve(
    records: Sequence[ModelScenarioRecord],
    team: Sequence[TeamCostRecord],
    *,
    drone_id: str,
    payload_kg: float,
    distance_m: float,
    weight_kg: float,
    weather: Weather,
) -> EstimateRetrieval:
    """Ближайшие записи по признакам, средние и предупреждения о покрытии набора."""
    own = [r for r in records if r.drone.id == drone_id]
    warnings: list[str] = []
    out_of_range = False
    if not own:
        warnings.append(f"В наборе нет сценариев для дрона {drone_id}")
        out_of_range = True
    else:
        d_min = min(r.route_distance_m for r in own)
        d_max = max(r.route_distance_m for r in own)
        w_min = min(r.cargo_weight_kg for r in own)
        w_max = max(r.cargo_weight_kg for r in own)
        if not d_min <= distance_m <= d_max:
            out_of_range = True
            warnings.append(
                f"Длина маршрута {distance_m / 1000:.1f} км вне диапазона набора для этого дрона "
                f"({d_min / 1000:.1f}–{d_max / 1000:.1f} км)"
            )
        if not w_min <= weight_kg <= w_max:
            out_of_range = True
            warnings.append(f"Масса {weight_kg:g} кг вне диапазона набора для этого дрона ({w_min:g}–{w_max:g} кг)")
        if not any(_weather_gap(r.weather, weather) == 0 or _same_weather(r.weather, weather) for r in own):
            warnings.append("Таких погодных условий в наборе нет — найдены ближайшие по значениям")

    scored = sorted(
        (
            (
                abs(r.route_distance_m - distance_m) / DISTANCE_SCALE_M
                + abs(r.cargo_weight_kg - weight_kg) / payload_kg
                + _weather_gap(r.weather, weather),
                r.id,
                r,
            )
            for r in own
        ),
        key=lambda t: (t[0], t[1]),
    )
    chosen = [r for _, _, r in scored[:TOP_K]]
    matches = [
        EstimateMatch(
            record_id=r.id,
            kind="model_scenario",
            score=round(score, 4),
            distance_delta_m=r.route_distance_m - distance_m,
            weight_delta_kg=round(r.cargo_weight_kg - weight_kg, 3),
            same_weather=_same_weather(r.weather, weather),
        )
        for score, _, r in scored[:TOP_K]
    ]

    team_own = sorted((t for t in team if t.drone_id == drone_id), key=lambda t: (abs(t.distance_m - distance_m), t.id))
    team_chosen = team_own[:TEAM_TOP_K]
    for t in team_chosen:
        matches.append(
            EstimateMatch(
                record_id=t.id,
                kind="team_cost",
                score=round(abs(t.distance_m - distance_m) / DISTANCE_SCALE_M, 4),
                distance_delta_m=t.distance_m - distance_m,
                weight_delta_kg=None,
                same_weather=None,
            )
        )
    if not team_own:
        warnings.append("В наборе команды нет записей для этого класса дрона")

    with_values = [r for r in chosen if r.status == "pass"]
    few = len(with_values) < MIN_VALUE_RECORDS
    if own and few:
        warnings.append(
            f"Похожих сценариев, проходящих проверку модели, {len(with_values)} из {len(chosen)} — оценка ненадёжна"
        )
    per_km = [
        r.model_cost_rub / units.m_to_km(r.route_distance_m)
        for r in with_values
        if r.model_cost_rub is not None and r.route_distance_m > 0
    ]
    averages = EstimateAverages(
        cost_rub=_mean([r.model_cost_rub for r in with_values]),
        delivery_duration_s=_mean([r.model_delivery_duration_s for r in with_values]),
        usable_range_m=_mean([r.model_usable_range_m for r in chosen]),
        cost_per_km_rub=_mean(per_km),
        records_with_values_count=len(with_values),
        team_cost_rub=_mean([t.cost_rub for t in team_chosen]),
    )
    return EstimateRetrieval(
        features=FEATURES,
        query_distance_m=distance_m,
        query_weight_kg=weight_kg,
        query_drone_id=drone_id,
        query_weather=weather,
        matches=matches,
        records=chosen,
        team_records=team_chosen,
        count=len(chosen) + len(team_chosen),
        averages=averages,
        out_of_range=out_of_range,
        few_matches=few,
        warnings=warnings,
    )


def is_finite(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)
