"""Сценарии расчёта (ARCHITECTURE §9): осторожный сценарий из базового и различия входов.

Чистые функции. Интерфейс подсветку различий не вычисляет — получает готовый список путей.
"""

from collections.abc import Sequence
from typing import Any

from app.domain.models import CalcInputs, InputDifference, OrderDraft, Weather, WeatherPreset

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
