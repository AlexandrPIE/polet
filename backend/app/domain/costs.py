"""Стоимость, простой, сравнение с автомобилем, рекомендация и порог ставки (ARCHITECTURE §7.5–7.7).

Чистые функции. ``None`` — «Нет данных» и никогда не заменяется нулём; деления на ноль нет.
"""

from collections.abc import Mapping, Sequence
import math

from app import units
from app.domain.checks import MODE_NAMES, fmt_min, fmt_rub
from app.domain.models import (
    BreakEven,
    Downtime,
    DowntimeVsBest,
    DroneAdvantage,
    Mode,
    Recommendation,
    Tariffs,
    VehicleResult,
    VehicleStatus,
    VsCar,
    downtime_vs_best_from,
    drone_vs_from,
)

DOWNTIME_MINUTES_DIGITS = 6
"""Минуты простоя округляются вверх после округления до 6 знаков: 1 800,000008 с — это 30 мин, а не 31
(время плеча — частное длины и скорости и несёт погрешность деления)."""


def cycle_cost_rub(tariffs: Tariffs, distance_m: float, duration_s: float) -> float | None:
    """``fixed + per_km × пробег (км) + per_hour × длительность (ч)``; любой тариф ``None`` → ``None``."""
    if tariffs.fixed_rub is None or tariffs.per_km_rub is None or tariffs.per_hour_rub is None:
        return None
    return (
        tariffs.fixed_rub
        + tariffs.per_km_rub * units.m_to_km(distance_m)
        + tariffs.per_hour_rub * units.s_to_h(duration_s)
    )


def cost_total_rub(cycle_costs: Sequence[float | None]) -> float | None:
    """Сумма по циклам; хотя бы одна неизвестная стоимость → ``None``."""
    if not cycle_costs or any(c is None for c in cycle_costs):
        return None
    return float(sum(c for c in cycle_costs if c is not None))


def cost_per_unit_rub(total_rub: float | None, units_count: int) -> float | None:
    """Стоимость на единицу прямого груза. ``units_count ≥ 1`` гарантирует валидация; иначе — ``None``."""
    if total_rub is None or units_count <= 0:
        return None
    return total_rub / units_count


def downtime_minutes(last_forward_delivery_s: float) -> int:
    """``ceil(last_forward_delivery_s / 60)`` — единственное округление внутри расчёта (§7.6)."""
    return max(0, math.ceil(round(units.s_to_min(last_forward_delivery_s), DOWNTIME_MINUTES_DIGITS)))


def downtime(applies: bool, rate_rub_per_min: float | None, last_forward_delivery_s: float) -> Downtime:
    """Три случая: простоя нет → потери 0; ставка неизвестна → ``None``; иначе минуты × ставка."""
    minutes = downtime_minutes(last_forward_delivery_s)
    if not applies:
        return Downtime(applies=False, duration_min=minutes, rate_rub_per_min=None, loss_rub=0.0)
    if rate_rub_per_min is None:
        return Downtime(applies=True, duration_min=minutes, rate_rub_per_min=None, loss_rub=None)
    return Downtime(applies=True, duration_min=minutes, rate_rub_per_min=rate_rub_per_min,
                    loss_rub=minutes * rate_rub_per_min)


def total_with_downtime_rub(cost_rub: float | None, loss_rub: float | None) -> float | None:
    if cost_rub is None or loss_rub is None:
        return None
    return cost_rub + loss_rub


def _diff(a: float | None, b: float | None) -> float | None:
    if a is None or b is None:
        return None
    return a - b


def vs_car(result: VehicleResult, car: VehicleResult) -> VsCar:
    """Разность с автомобилем: положительная — дороже / медленнее. Только при обоих значениях."""
    return VsCar(
        cost_diff_rub=_diff(result.cost_total_rub, car.cost_total_rub),
        time_diff_s=_diff(result.last_forward_delivery_s, car.last_forward_delivery_s),
        total_diff_rub=_diff(result.total_with_downtime_rub, car.total_with_downtime_rub),
        downtime_diff_rub=_diff(_loss(result), _loss(car)),
    )


def _loss(result: VehicleResult) -> float | None:
    return result.downtime.loss_rub if result.downtime is not None else None


def drone_advantage(results: Mapping[Mode, VehicleResult]) -> DroneAdvantage:
    """Выгода дрона перед автомобилем и вертолётом: положительная — дрон дешевле / быстрее.

    Главное — итог с простоем. Сравнение — только когда и дрон, и другой транспорт проходят проверку.
    """
    drone = results["drone"].model_dump()
    return DroneAdvantage.model_validate(
        {
            "car": drone_vs_from(drone, results["car"].model_dump()),
            "helicopter": drone_vs_from(drone, results["helicopter"].model_dump()),
        }
    )


def downtime_vs_best(results: Mapping[Mode, VehicleResult], best: Mode | None) -> DowntimeVsBest:
    """Потери от простоя сверх лучшего варианта: у остальных — их потери минус потери рекомендованного."""
    return DowntimeVsBest.model_validate(downtime_vs_best_from({m: r.model_dump() for m, r in results.items()}, best))


MODE_ORDER: tuple[Mode, ...] = ("drone", "car", "helicopter")


def recommend(results: Mapping[Mode, VehicleResult]) -> Recommendation:
    """Минимум совокупных затрат среди проходящих проверку с известным итогом (§7.7).

    При равенстве — порядок дрон, автомобиль, вертолёт. Автомобиль может быть рекомендован и при проходящем дроне.
    """
    candidates = [
        (results[m].total_with_downtime_rub, i, m)
        for i, m in enumerate(MODE_ORDER)
        if results[m].status == "pass" and results[m].total_with_downtime_rub is not None
    ]
    if not candidates:
        passing = [m for m in MODE_ORDER if results[m].status == "pass"]
        if not passing:
            reason = "Рекомендации нет: ни один вид транспорта не проходит проверку модели"
        else:
            names = ", ".join(MODE_NAMES[m].lower() for m in passing)
            reason = (
                f"Рекомендации нет: проходят проверку ({names}), но совокупные затраты неизвестны —"
                " не задан тариф или ставка простоя"
            )
        return Recommendation(mode=None, reason=reason)
    total, _, mode = min(candidates)
    best = results[mode]
    loss = best.downtime.loss_rub if best.downtime else None
    others = [m for _, _, m in sorted(candidates) if m != mode]
    tail = ""
    if others:
        tail = "; далее: " + ", ".join(
            f"{MODE_NAMES[m].lower()} {fmt_rub(results[m].total_with_downtime_rub or 0)}" for m in others
        )
    if best.downtime is not None and best.downtime.applies and loss is not None and best.cost_total_rub is not None:
        parts = f"перевозка {fmt_rub(best.cost_total_rub)} + простой {fmt_rub(loss)} = {fmt_rub(total or 0)}"
    else:
        parts = f"перевозка {fmt_rub(total or 0)}, простоя нет"
    return Recommendation(mode=mode, reason=f"{MODE_NAMES[mode]}: наименьшие совокупные затраты — {parts}{tail}")


def _not_passing_note(drone: VehicleStatus, car: VehicleStatus) -> str:
    """Почему порог не считается, по статусам: «не проходит проверку модели» (``fail``) и «не хватает данных»
    (``insufficient_data``) — разные причины, и текст их не смешивает."""
    failed = [name for name, status in (("дрон", drone), ("автомобиль", car)) if status == "fail"]
    no_data = [name for name, status in (("дрона", drone), ("автомобиля", car)) if status == "insufficient_data"]
    parts: list[str] = []
    if len(failed) == 2:
        parts.append("дрон и автомобиль не проходят проверку модели")
    elif failed:
        parts.append(f"{failed[0]} не проходит проверку модели")
    if no_data:
        parts.append(f"для {' и '.join(no_data)} не хватает данных")
    return "Порог не считается: " + ", ".join(parts)


def break_even(drone: VehicleResult, car: VehicleResult) -> BreakEven:
    """Порог ставки простоя ``(C_дрон − C_авто) / (T_авто − T_дрон)``, ₽/мин; ``T`` — по последней доставке.

    Считается, только если оба проходят проверку, стоимости известны, дрон быстрее и дороже.
    """
    if drone.status != "pass" or car.status != "pass":
        return BreakEven(rate_rub_per_min=None, note=_not_passing_note(drone.status, car.status))
    c_d, c_a = drone.cost_total_rub, car.cost_total_rub
    t_d, t_a = drone.last_forward_delivery_s, car.last_forward_delivery_s
    if c_d is None or c_a is None:
        return BreakEven(rate_rub_per_min=None, note="Порог не считается: стоимость перевозки неизвестна")
    if t_d is None or t_a is None:
        return BreakEven(rate_rub_per_min=None, note="Порог не считается: время доставки неизвестно")
    dt_min = units.s_to_min(t_a - t_d)
    if dt_min <= 0:
        return BreakEven(
            rate_rub_per_min=None,
            note=f"Порог не считается: дрон не быстрее автомобиля (доставка {fmt_min(t_d)} против {fmt_min(t_a)})",
        )
    if c_d <= c_a:
        return BreakEven(
            rate_rub_per_min=None,
            note="Порог не считается: дрон и быстрее, и не дороже автомобиля — выгоднее при любой ставке простоя",
        )
    rate = (c_d - c_a) / dt_min
    return BreakEven(
        rate_rub_per_min=rate,
        note=(
            f"При ставке простоя выше {fmt_rub(rate)}/мин дрон выгоднее автомобиля по совокупным затратам: "
            f"({fmt_rub(c_d)} − {fmt_rub(c_a)}) / ({fmt_min(t_a)} − {fmt_min(t_d)})"
        ),
    )
