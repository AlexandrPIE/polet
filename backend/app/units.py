"""Единственное место перевода единиц (ARCHITECTURE §4).

Внутри расчёта и в результатах API: метры, секунды, килограммы, рубли.
Справочники и ввод пользователя: км, минуты, часы, км/ч.
"""

from app.domain.models import UnitInfo

M_PER_KM = 1000.0
S_PER_MIN = 60.0
S_PER_H = 3600.0


def km_to_m(km: float) -> float:
    return km * M_PER_KM


def m_to_km(m: float) -> float:
    return m / M_PER_KM


def min_to_s(minutes: float) -> float:
    return minutes * S_PER_MIN


def s_to_min(seconds: float) -> float:
    return seconds / S_PER_MIN


def h_to_s(hours: float) -> float:
    return hours * S_PER_H


def s_to_h(seconds: float) -> float:
    return seconds / S_PER_H


def kmh_to_mps(kmh: float) -> float:
    """км/ч → м/с."""
    return kmh * M_PER_KM / S_PER_H


def mps_to_kmh(mps: float) -> float:
    """м/с → км/ч."""
    return mps * S_PER_H / M_PER_KM


UNITS: list[UnitInfo] = [
    UnitInfo(suffix="_m", unit="м", quantity="расстояние"),
    UnitInfo(suffix="_km", unit="км", quantity="расстояние (справочники)"),
    UnitInfo(suffix="_s", unit="с", quantity="время (модельное, от момента планирования)"),
    UnitInfo(suffix="_min", unit="мин", quantity="время (справочники и ввод)"),
    UnitInfo(suffix="_h", unit="ч", quantity="время (срок доставки)"),
    UnitInfo(suffix="_kg", unit="кг", quantity="масса"),
    UnitInfo(suffix="_rub", unit="₽", quantity="деньги"),
    UnitInfo(suffix="_rub_per_min", unit="₽/мин", quantity="ставка простоя"),
    UnitInfo(suffix="_kmh", unit="км/ч", quantity="скорость"),
    UnitInfo(suffix="_ms", unit="м/с", quantity="скорость ветра"),
    UnitInfo(suffix="_c", unit="°C", quantity="температура"),
    UnitInfo(suffix="_fraction", unit="доля 0–1", quantity="доля пути"),
]
"""Расшифровка суффиксов для ``GET /api/reference``."""
