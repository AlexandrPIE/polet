"""Сценарии расчёта (ARCHITECTURE §9): осторожный сценарий из базового, различия входов и разности итогов.

Чистые функции. Интерфейс ни подсветку различий, ни разности итогов не вычисляет — получает их готовыми.
"""

from collections.abc import Callable, Sequence
from typing import Any

from app.domain.models import (
    CalcInputs,
    CalculationResult,
    InputDifference,
    OrderDraft,
    RubDelta,
    ScenarioResultsDiff,
    SecondsDelta,
    VehicleResult,
    Weather,
    WeatherPreset,
)

CAUTIOUS_PRESET_ID = "cautious"


def cautious_weather(presets: Sequence[WeatherPreset]) -> Weather:
    """Погода осторожного сценария из справочника."""
    for preset in presets:
        if preset.id == CAUTIOUS_PRESET_ID:
            return preset.weather
    raise ValueError("В справочнике нет погодного сценария «Осторожный» (cautious)")


def make_cautious[T: (CalcInputs, OrderDraft)](base: T, weather: Weather) -> T:
    """Осторожный сценарий: копия входов базового + погода ``cautious``. Остальные входы не меняются."""
    if weather.preset != CAUTIOUS_PRESET_ID:
        raise ValueError(f"Ожидается погода осторожного сценария, получено {weather.preset!r}")
    return base.model_copy(update={"weather": weather.model_copy(deep=True)}, deep=True)


def _walk(path: str, a: Any, b: Any, out: list[InputDifference]) -> None:
    if isinstance(a, dict) and isinstance(b, dict):
        keys = list(a) + [k for k in b if k not in a]
        for key in keys:
            _walk(f"{path}.{key}" if path else str(key), a.get(key), b.get(key), out)
        return
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
            _walk(f"{path}.{i}", x, y, out)
        return
    same_kind = type(a) is type(b) or (_is_number(a) and _is_number(b))
    if a != b or not same_kind:
        out.append(InputDifference(path=path, a=a, b=b))


def _is_number(x: Any) -> bool:
    return isinstance(x, int | float) and not isinstance(x, bool)


def diff_inputs(a: CalcInputs | OrderDraft, b: CalcInputs | OrderDraft) -> list[InputDifference]:
    """Различающиеся пути входов (относительно ``CalcInputs``, например ``weather.wind_ms``) с обоими значениями.

    Порядок — порядок полей ``CalcInputs``. Если в одном сценарии объект (``return_cargo``,
    ``vehicle_overrides.drone``), а в другом ``null``, различие одно — по пути объекта целиком.
    Числа сравниваются по значению: ``5`` и ``5.0`` равны.
    """
    out: list[InputDifference] = []
    _walk("", a.model_dump(mode="json"), b.model_dump(mode="json"), out)
    return out


def _delta(a: float | None, b: float | None) -> float | None:
    """``b − a`` только при обоих значениях: отсутствие данных не превращается в ноль."""
    return None if a is None or b is None else b - a


def _seconds(a: float | None, b: float | None) -> SecondsDelta:
    return SecondsDelta(a_s=a, b_s=b, delta_s=_delta(a, b))


def _rub(a: float | None, b: float | None) -> RubDelta:
    return RubDelta(a_rub=a, b_rub=b, delta_rub=_delta(a, b))


def diff_results(
    a: CalculationResult | None,
    b: CalculationResult | None,
    *,
    a_matches_inputs: bool,
    b_matches_inputs: bool,
) -> ScenarioResultsDiff:
    """Итоги дрона двух сценариев и разности ``B − A`` (ARCHITECTURE §9). ``None`` — сценарий не рассчитан.

    Значения берутся из ``VehicleResult`` как есть; у непроходящего дрона они ``null`` (D12), и разность тоже
    ``null``. Флаги ``*_matches_inputs`` передаются из сценария (``Scenario.result_matches_inputs``).
    """
    da = a.vehicles.drone if a is not None else None
    db = b.vehicles.drone if b is not None else None

    def pick(v: VehicleResult | None, get: Callable[[VehicleResult], float | None]) -> float | None:
        return None if v is None else get(v)

    def loss(v: VehicleResult) -> float | None:
        return v.downtime.loss_rub if v.downtime is not None else None

    a_status = da.status if da is not None else None
    b_status = db.status if db is not None else None
    return ScenarioResultsDiff(
        a_status=a_status,
        b_status=b_status,
        status_differs=a_status != b_status,
        a_result_matches_inputs=a is not None and a_matches_inputs,
        b_result_matches_inputs=b is not None and b_matches_inputs,
        last_forward_delivery=_seconds(
            pick(da, lambda v: v.last_forward_delivery_s), pick(db, lambda v: v.last_forward_delivery_s)
        ),
        return_delivered=_seconds(pick(da, lambda v: v.return_delivered_s), pick(db, lambda v: v.return_delivered_s)),
        returned_to_base=_seconds(pick(da, lambda v: v.returned_to_base_s), pick(db, lambda v: v.returned_to_base_s)),
        cost_total=_rub(pick(da, lambda v: v.cost_total_rub), pick(db, lambda v: v.cost_total_rub)),
        downtime_loss=_rub(pick(da, loss), pick(db, loss)),
        total_with_downtime=_rub(
            pick(da, lambda v: v.total_with_downtime_rub), pick(db, lambda v: v.total_with_downtime_rub)
        ),
    )
