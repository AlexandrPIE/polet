"""Оценка DeepSeek по набору модельных сценариев (ARCHITECTURE §17.3).

1. Тем же ядром, что ``POST /calculate``, считаются маршрут и проверка рейса: длина маршрута дрона — по геометрии,
   которая на карте (прямой или обход), модель её не меняет; статус проверки модели сохраняется как есть.
2. ``scenario_dataset.retrieve`` находит похожие сценарии (дрон, расстояние, масса, погода) и записи набора команды,
   считает средние и предупреждения о покрытии.
3. Провайдеру уходит только нужное: параметры заявки, дрона и погоды, результат проверки рейса, найденные записи с
   ID и происхождением, их число и средние, список недостающих данных. Названия точек и прочие заявки не уходят.
4. Ответ проверяется на сервере: структура и типы; ID только из переданных; значения в рублях, секундах, метрах
   в пределах использованных записей (с допуском) и абсолютных границ. Непрошедшее значение — ``null`` с причиной.
5. Отрицательная проверка рейса оценкой не отменяется: ``usable_in_calculation = false``.
6. Результат со снимком входа, временем, моделью, записями и версиями сохраняется (``ai_estimates``).
"""

from collections.abc import Sequence
from datetime import UTC, datetime
import hashlib
import json
import math
from typing import Annotated, Any
import uuid

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.api.errors import not_found
from app.config import SCENARIO_TZ, Settings
from app.domain import costs, engine, scenario_dataset
from app.domain.models import (
    AiEstimate,
    AiEstimateCreate,
    AiEstimateStatus,
    CalcInputs,
    CalculationResult,
    EstimateComparison,
    EstimateComparisonRow,
    EstimateFlightCheck,
    EstimateRetrieval,
    EstimateValues,
    Mode,
    Reference,
    VehicleResult,
)
from app.services import orders as orders_service
from app.services import deepseek_client, scenario_data
from app.services.deepseek_client import DeepSeekError
from app.storage import ai_repo
from app.storage.db import connection

PROMPT_VERSION = "estimate-2"

COST_TOLERANCE = 0.25
DURATION_TOLERANCE = 0.25
RANGE_TOLERANCE = 0.10
MAX_COST_RUB = 10_000_000.0
MAX_DURATION_S = 7 * 24 * 3600.0
MAX_RANGE_M = 500_000.0

SYSTEM_PROMPT = """Ты — помощник логиста в демонстрационном приложении Pilot (доставка дроном на месторождении).
Тебе передают параметры заявки, результат проверки рейса расчётной моделью и записи из набора МОДЕЛЬНЫХ сценариев
(они посчитаны формулой, это не история полётов) и синтетического набора команды (только расстояние и стоимость).

Оцени для текущей заявки: среднюю стоимость перевозки (рубли), среднюю длительность доставки от начала подготовки
до передачи груза (секунды), доступную дальность дрона на одном заряде при этих условиях (метры).

Правила:
- опирайся только на переданные записи; в used_record_ids перечисли ID записей, на которые опирается оценка;
  не придумывай ID и значения;
- если для показателя нет записей с этим значением или данных недостаточно — верни null и объясни в limitations;
- значения должны оставаться в пределах значений использованных записей; длину маршрута не меняй;
- оценка не является разрешением на полёт и не отменяет результат проверки рейса;
- пиши по-русски, коротко.

Ответь ТОЛЬКО одним объектом json без пояснений вокруг:
{"cost_rub": число|null, "delivery_duration_s": число|null, "usable_range_m": число|null,
 "used_record_ids": ["MS-0001", ...], "explanation": "1–3 предложения", "limitations": ["..."],
 "missing_data": ["..."]}"""


class _Reply(BaseModel):
    """Ожидаемый ответ модели. Лишние ключи игнорируются; строки вместо чисел — ошибка."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    cost_rub: Annotated[float, Field(strict=True)] | None = None
    delivery_duration_s: Annotated[float, Field(strict=True)] | None = None
    usable_range_m: Annotated[float, Field(strict=True)] | None = None
    used_record_ids: list[Annotated[str, Field(max_length=64)]] = Field(default_factory=list, max_length=50)
    explanation: Annotated[str, Field(max_length=2000)] | None = None
    limitations: list[Annotated[str, Field(max_length=500)]] = Field(default_factory=list, max_length=20)
    missing_data: list[Annotated[str, Field(max_length=500)]] = Field(default_factory=list, max_length=20)


def inputs_hash(inputs: CalcInputs) -> str:
    canonical = json.dumps(inputs.model_dump(mode="json"), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _now() -> datetime:
    return datetime.now(UTC).astimezone(SCENARIO_TZ)


# ---------------------------------------------------------------------------
# Контекст
# ---------------------------------------------------------------------------


def _flight_check(result: CalculationResult) -> EstimateFlightCheck:
    drone = result.vehicles.drone
    blocking = [f for f in drone.findings if f.severity in ("fail", "insufficient")]
    if drone.status == "pass":
        message = "Рейс дрона проходит проверку модели. Это не допуск к полёту"
    elif drone.status == "fail":
        message = "Рейс дрона не проходит проверку модели. Оценка DeepSeek этот результат не отменяет и в расчёт не подставляется"
    else:
        message = "Для проверки рейса дрона недостаточно данных. Оценка DeepSeek этот результат не отменяет и в расчёт не подставляется"
    return EstimateFlightCheck(
        drone_id=drone.vehicle_id,
        status=drone.status,
        findings=blocking,
        formula_delivery_duration_s=drone.last_forward_delivery_s,
        formula_cost_rub=drone.cost_total_rub,
        formula_usable_range_m=drone.usable_range_m,
        message=message,
    )


def _missing_data(inputs: CalcInputs, retrieval: EstimateRetrieval) -> list[str]:
    missing: list[str] = ["Фактических полётов в наборе нет: все записи — модельные сценарии и синтетика команды"]
    if inputs.forward.divisible:
        missing.append("Деление груза на несколько рейсов в наборе не моделируется: там груз едет целиком")
    if inputs.forward.ready_after_min > 0:
        missing.append("Ожидание готовности груза в наборе не моделируется")
    if inputs.return_cargo is not None:
        missing.append("Обратный груз в наборе не моделируется")
    if inputs.weather.preset == "custom":
        missing.append("Погода изменена вручную — в наборе только три модельных погодных сценария")
    if inputs.vehicle_overrides.drone is not None:
        missing.append("Скорость или тарифы дрона изменены — набор посчитан по справочнику")
    infra = inputs.infrastructure
    if (infra.pad_origin, infra.pad_destination, infra.charging_base, infra.charging_site) != ("yes", "yes", "yes", "yes"):
        missing.append("Инфраструктура заявки отличается от условий набора (там площадки и зарядка есть)")
    if retrieval.averages.records_with_values_count == 0:
        missing.append("Среди похожих сценариев нет проходящих проверку модели — показателей для оценки нет")
    return missing + retrieval.warnings


def _context(inputs: CalcInputs, result: CalculationResult, retrieval: EstimateRetrieval, missing: Sequence[str]) -> dict[str, Any]:
    resolved = result.resolved
    drone = resolved.vehicles.drone
    check = _flight_check(result)
    return {
        "request": {
            "route_distance_m": round(resolved.drone_air_route.distance_m, 1),
            "drone_route": resolved.scenario.drone_route,
            "cargo_weight_kg": inputs.forward.weight_kg,
            "cargo_divisible": inputs.forward.divisible,
            "cargo_ready_after_s": inputs.forward.ready_after_min * 60,
            "has_return_cargo": inputs.return_cargo is not None,
        },
        "drone": {
            "id": drone.id,
            "name": drone.name,
            "payload_kg": drone.payload_kg,
            "speed_kmh": drone.speed_kmh,
            "range_km": drone.range_km,
            "reserve_factor": drone.reserve_factor,
            "weather_limits": drone.weather_limits.model_dump(mode="json") if drone.weather_limits else None,
        },
        "weather": inputs.weather.model_dump(mode="json"),
        "infrastructure": inputs.infrastructure.model_dump(mode="json"),
        "flight_check": {
            "status": check.status,
            "findings": [f.message for f in check.findings],
        },
        "model_scenarios": [
            {
                "id": r.id,
                "provenance": "synthetic: модельный сценарий, посчитан формулой",
                "drone_id": r.drone.id,
                "route_distance_m": r.route_distance_m,
                "cargo_weight_kg": r.cargo_weight_kg,
                "weather_preset": r.weather.preset,
                "status": r.status,
                "delivery_duration_s": r.model_delivery_duration_s,
                "cost_rub": r.model_cost_rub,
                "usable_range_m": r.model_usable_range_m,
            }
            for r in retrieval.records
        ],
        "team_cost_records": [
            {
                "id": t.id,
                "provenance": "synthetic: набор команды, только расстояние и стоимость",
                "transport_type": t.transport_type,
                "distance_m": t.distance_m,
                "cost_rub": t.cost_rub,
            }
            for t in retrieval.team_records
        ],
        "records_count": retrieval.count,
        "averages": retrieval.averages.model_dump(mode="json"),
        "missing_data": list(missing),
    }


SENT_TO_PROVIDER = [
    "длина маршрута дрона, масса груза и можно ли его делить, готовность груза, наличие обратного груза",
    "модельные характеристики выбранного дрона и погодные условия",
    "площадки, зарядка и связь из условий расчёта",
    "итог проверки рейса моделью и её причины",
    "найденные записи набора с ID и происхождением, их число и средние",
    "список недостающих данных",
]


# ---------------------------------------------------------------------------
# Проверка ответа
# ---------------------------------------------------------------------------


def _check_value(
    name: str,
    value: float | None,
    support: Sequence[float],
    tolerance: float,
    hard_max: float,
    issues: list[str],
) -> float | None:
    if value is None:
        return None
    if not math.isfinite(value) or value < 0:
        issues.append(f"{name}: недопустимое значение")
        return None
    if value > hard_max:
        issues.append(f"{name}: значение вне допустимых границ")
        return None
    if not support:
        issues.append(f"{name}: среди указанных моделью записей нет ни одной с этим показателем")
        return None
    lo, hi = min(support) * (1 - tolerance), max(support) * (1 + tolerance)
    if not lo <= value <= hi:
        issues.append(
            f"{name}: {value:,.0f} вне диапазона использованных записей ({min(support):,.0f}–{max(support):,.0f}"
            f" с допуском {tolerance:.0%})".replace(",", " ")
        )
        return None
    return value


def validate_reply(data: dict[str, Any], retrieval: EstimateRetrieval) -> tuple[AiEstimateStatus, str, dict[str, Any]]:
    """Ответ модели → статус, сообщение и проверенные поля. Без ввода-вывода (тестируется отдельно)."""
    try:
        reply = _Reply.model_validate(data)
    except ValidationError as exc:
        paths = sorted({".".join(str(p) for p in e["loc"]) or "ответ" for e in exc.errors()})
        return (
            "invalid_response",
            f"Ответ модели не прошёл проверку структуры: {', '.join(paths[:5])}",
            {"model_values": None, "issues": [f"Неверный тип или формат поля: {p}" for p in paths[:10]]},
        )
    model_values = EstimateValues(
        cost_rub=reply.cost_rub, delivery_duration_s=reply.delivery_duration_s, usable_range_m=reply.usable_range_m
    )
    issues: list[str] = []
    ids = list(dict.fromkeys(i.strip() for i in reply.used_record_ids if i.strip()))
    records = {r.id: r for r in retrieval.records}
    team = {t.id: t for t in retrieval.team_records}
    unknown = [i for i in ids if i not in records and i not in team]
    common = {
        "model_values": model_values,
        "used_record_ids": [i for i in ids if i in records or i in team],
        "explanation": reply.explanation,
        "limitations": reply.limitations,
        "model_missing": reply.missing_data,
    }
    empty = EstimateValues(cost_rub=None, delivery_duration_s=None, usable_range_m=None)
    if unknown:
        issues.append(f"Модель сослалась на записи, которых не было в запросе: {', '.join(unknown[:5])}")
        return "rejected", "Оценка отклонена: ссылки на непереданные записи", {**common, "estimate": empty, "issues": issues}

    used_records = [records[i] for i in ids if i in records]
    used_team = [team[i] for i in ids if i in team]
    cost = _check_value(
        "Стоимость",
        reply.cost_rub,
        [r.model_cost_rub for r in used_records if r.model_cost_rub is not None] + [t.cost_rub for t in used_team],
        COST_TOLERANCE,
        MAX_COST_RUB,
        issues,
    )
    duration = _check_value(
        "Длительность",
        reply.delivery_duration_s,
        [r.model_delivery_duration_s for r in used_records if r.model_delivery_duration_s is not None],
        DURATION_TOLERANCE,
        MAX_DURATION_S,
        issues,
    )
    rng = _check_value(
        "Дальность",
        reply.usable_range_m,
        [r.model_usable_range_m for r in used_records if r.model_usable_range_m is not None],
        RANGE_TOLERANCE,
        MAX_RANGE_M,
        issues,
    )
    estimate = EstimateValues(cost_rub=cost, delivery_duration_s=duration, usable_range_m=rng)
    accepted = sum(v is not None for v in (cost, duration, rng))
    given = sum(v is not None for v in (reply.cost_rub, reply.delivery_duration_s, reply.usable_range_m))
    if accepted == 0:
        reason = "; ".join(issues) if issues else "модель сообщила, что данных недостаточно"
        return "rejected", f"Нет данных: {reason}", {**common, "estimate": estimate, "issues": issues}
    if accepted < given:
        return "partial", "Часть оценки не прошла проверку и не показывается", {**common, "estimate": estimate, "issues": issues}
    return "ok", "Оценка прошла проверку на сервере", {**common, "estimate": estimate, "issues": issues}


# ---------------------------------------------------------------------------
# Сравнение с оценкой
# ---------------------------------------------------------------------------


def _row(mode: Mode, source: str, r: VehicleResult) -> EstimateComparisonRow:
    return EstimateComparisonRow(
        mode=mode,
        source=source,  # type: ignore[arg-type]
        status=r.status,
        delivery_duration_s=r.last_forward_delivery_s,
        cost_rub=r.cost_total_rub,
        downtime_min=r.downtime.duration_min if r.downtime else None,
        downtime_loss_rub=r.downtime.loss_rub if r.downtime else None,
        total_rub=r.total_with_downtime_rub,
    )


def comparison(result: CalculationResult, values: EstimateValues) -> EstimateComparison:
    """Дрон с временем и стоимостью DeepSeek, простой — по правилу §7.6 (``costs.downtime``); остальное — формула."""
    assert values.cost_rub is not None and values.delivery_duration_s is not None
    resolved = result.resolved
    v = result.vehicles
    downtime = costs.downtime(resolved.downtime_applies, resolved.downtime_rate_rub_per_min, values.delivery_duration_s)
    drone_ai = v.drone.model_copy(
        update={
            "last_forward_delivery_s": values.delivery_duration_s,
            "cost_total_rub": values.cost_rub,
            "downtime": downtime,
            "total_with_downtime_rub": costs.total_with_downtime_rub(values.cost_rub, downtime.loss_rub),
        }
    )
    with_ai = costs.recommend({"drone": drone_ai, "car": v.car, "helicopter": v.helicopter})
    return EstimateComparison(
        rows=[
            _row("drone", "formula", v.drone),
            _row("drone", "deepseek_estimate", drone_ai),
            _row("car", "formula", v.car),
            _row("helicopter", "formula", v.helicopter),
        ],
        downtime_applies=resolved.downtime_applies,
        downtime_rate_rub_per_min=resolved.downtime_rate_rub_per_min,
        recommendation_formula=result.recommendation,
        recommendation_with_estimate=with_ai,
        used_metrics=[
            "Дрон: время доставки и стоимость перевозки — оценка DeepSeek",
            "Дрон: потери от простоя — по правилу модели (минуты вверх × ставка) от времени DeepSeek",
            "Автомобиль и вертолёт — расчёт по формуле без изменений",
            "Проверка рейса дрона — по формуле; оценка DeepSeek её не отменяет",
        ],
    )


# ---------------------------------------------------------------------------
# Операции
# ---------------------------------------------------------------------------


def create_estimate(
    settings: Settings,
    reference: Reference,
    body: AiEstimateCreate,
    *,
    osrm_transport: httpx.BaseTransport | None = None,
    deepseek_transport: httpx.BaseTransport | None = None,
) -> AiEstimate:
    inputs = body.inputs
    result = orders_service.calculate_inputs(settings, reference, inputs, transport=osrm_transport)
    resolved = result.resolved
    route_m = resolved.drone_air_route.distance_m
    dataset = scenario_data.load_dataset()
    retrieval = scenario_dataset.retrieve(
        dataset.records,
        dataset.team_records,
        drone_id=resolved.vehicles.drone.id,
        payload_kg=resolved.vehicles.drone.payload_kg,
        distance_m=route_m,
        weight_kg=inputs.forward.weight_kg,
        weather=inputs.weather,
    )
    missing = _missing_data(inputs, retrieval)
    check = _flight_check(result)
    base: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "created_at": _now(),
        "provider_host": deepseek_client.provider_host(settings),
        "prompt_version": PROMPT_VERSION,
        "formula_version": engine.FORMULA_VERSION,
        "dataset_version": dataset.info.version,
        "order_id": body.order_id,
        "inputs": inputs,
        "inputs_hash": inputs_hash(inputs),
        "route_distance_m": route_m,
        "drone_route": resolved.scenario.drone_route if resolved.air_route.detour is not None else "direct",
        "flight_check": check,
        "retrieval": retrieval,
        "sent_to_provider": SENT_TO_PROVIDER,
    }
    empty = EstimateValues(cost_rub=None, delivery_duration_s=None, usable_range_m=None)
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(_context(inputs, result, retrieval, missing), ensure_ascii=False)},
    ]
    try:
        reply = deepseek_client.chat_json(settings, messages, transport=deepseek_transport)
    except DeepSeekError as exc:
        estimate = AiEstimate(
            **base,
            status=exc.status,
            status_message=exc.message,
            model=settings.deepseek_model,
            model_values=None,
            estimate=empty,
            used_record_ids=[],
            explanation=None,
            limitations=[],
            missing_data=missing,
            validation_issues=[],
            usable_in_calculation=False,
            comparison=None,
            error=exc.to_model(),
        )
    else:
        status, message, checked = validate_reply(reply.data, retrieval)
        values: EstimateValues = checked.get("estimate", empty)
        usable = (
            status in ("ok", "partial")
            and values.cost_rub is not None
            and values.delivery_duration_s is not None
            and check.status == "pass"
        )
        if status in ("ok", "partial") and check.status != "pass":
            message += ". Проверка рейса не пройдена — в расчёт оценка не подставляется"
        model_missing = [m for m in checked.get("model_missing", []) if m not in missing]
        estimate = AiEstimate(
            **base,
            status=status,
            status_message=message,
            model=reply.model,
            model_values=checked.get("model_values"),
            estimate=values,
            used_record_ids=checked.get("used_record_ids", []),
            explanation=checked.get("explanation"),
            limitations=checked.get("limitations", []),
            missing_data=missing + model_missing,
            validation_issues=checked.get("issues", []),
            usable_in_calculation=usable,
            comparison=comparison(result, values) if usable else None,
            error=None,
        )
    with connection(settings.db_path) as conn:
        ai_repo.insert_estimate(conn, estimate)
    return estimate


def get_estimate(settings: Settings, estimate_id: str) -> AiEstimate:
    with connection(settings.db_path) as conn:
        estimate = ai_repo.get_estimate(conn, estimate_id)
    if estimate is None:
        raise not_found("Оценка DeepSeek не найдена")
    return estimate
