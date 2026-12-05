"""Проверки расчётного ядра (ARCHITECTURE §7.1–7.3) и разбиение груза по рейсам (§7.2).

Чистые функции без ввода-вывода. Каждая проверка возвращает список ``Finding`` с конкретным
сообщением по-русски и числами; собираются ВСЕ сработавшие проверки. Итоговый статус — ``status_of``.
Перевод единиц — только через ``app.units``.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
import math
from typing import Any

from app import units
from app.domain.models import (
    AirRoute,
    Connectivity,
    Finding,
    FindingCode,
    FindingSeverity,
    LegCargo,
    Mode,
    Point,
    Precipitation,
    RoadRoute,
    Tariffs,
    Tri,
    Vehicle,
    VehicleStatus,
    Weather,
    WeatherLimits,
)

REL_EPS = 1e-9
"""Относительный допуск сравнений масс: 5 кг / 1 место и 5,000000001 кг — одно и то же."""

NEAR_TEMPERATURE_MARGIN_C = 5.0
"""Температура «близко к пределу»: ниже предела + 5 °C (§7.3)."""

PRECIPITATION_ORDER: dict[Precipitation, int] = {"none": 0, "light": 1, "heavy": 2}
PRECIPITATION_NAMES: dict[Precipitation, str] = {"none": "нет", "light": "слабые", "heavy": "сильные"}
TARIFF_NAMES: dict[str, str] = {
    "fixed_rub": "выезд/вылет, ₽",
    "per_km_rub": "₽/км",
    "per_hour_rub": "₽/ч",
}
MODE_NAMES: dict[Mode, str] = {"drone": "Дрон", "car": "Автомобиль", "helicopter": "Вертолёт"}


# ---------------------------------------------------------------------------
# Числа в сообщениях (только текст причин; форматирование интерфейса — во frontend)
# ---------------------------------------------------------------------------


def _num(value: float, digits: int, *, strip: bool) -> str:
    text = f"{abs(value):,.{digits}f}".replace(",", " ").replace(".", ",")
    if strip and "," in text:
        text = text.rstrip("0").rstrip(",")
    if value < 0 and text.strip("0, "):
        text = "−" + text
    return text


def fmt_km(m: float) -> str:
    """Метры → «67,6 км»."""
    return f"{_num(units.m_to_km(m), 1, strip=False)} км"


def fmt_m(m: float) -> str:
    return f"{_num(m, 0, strip=True)} м"


def fmt_kg(kg: float) -> str:
    return f"{_num(kg, 2, strip=True)} кг"


def fmt_min(s: float) -> str:
    """Секунды → «12,8 мин» (один знак, без «,0»)."""
    return f"{_num(units.s_to_min(s), 1, strip=True)} мин"


def fmt_rub(rub: float) -> str:
    return f"{_num(rub, 0, strip=True)} ₽"


def fmt_ratio(x: float) -> str:
    return _num(x, 2, strip=True)


def fmt_plain(x: float) -> str:
    return _num(x, 1, strip=True)


def fmt_count(n: int, one: str, few: str, many: str) -> str:
    """Число с существительным: 1 цикл, 3 цикла, 5 циклов."""
    n10, n100 = n % 10, n % 100
    if n10 == 1 and n100 != 11:
        word = one
    elif 2 <= n10 <= 4 and not 12 <= n100 <= 14:
        word = few
    else:
        word = many
    return f"{n} {word}"


def fmt_cycles(indices: Sequence[int]) -> str:
    return ", ".join(str(i) for i in indices)


def finding(code: FindingCode, severity: FindingSeverity, message: str, **data: Any) -> Finding:
    return Finding(code=code, severity=severity, message=message, data=data)


def status_of(findings: Iterable[Finding]) -> VehicleStatus:
    """Есть ``fail`` → не проходит; иначе есть ``insufficient`` → недостаточно данных; иначе проходит (§7.3)."""
    severities = {f.severity for f in findings}
    if "fail" in severities:
        return "fail"
    if "insufficient" in severities:
        return "insufficient_data"
    return "pass"


def _leq(a: float, b: float) -> bool:
    """``a ≤ b`` с относительным допуском на погрешность деления."""
    return a <= b * (1 + REL_EPS)


# ---------------------------------------------------------------------------
# Груз и число рейсов (§7.2)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class LegPlan:
    """Разбиение груза одного направления по рейсам: целые места, ``per_trip`` мест за рейс."""

    units: int
    weight_kg: float
    unit_kg: float
    per_trip: int
    trips: int

    def units_in_trip(self, trip_index: int) -> int:
        """Мест в рейсе ``trip_index`` (с 0): по ``per_trip`` в первых рейсах, остаток — в последнем."""
        if trip_index >= self.trips:
            return 0
        return min(self.per_trip, self.units - trip_index * self.per_trip)


@dataclass(frozen=True)
class CargoPlan:
    """Груз обоих направлений. ``forward``/``ret`` — ``None``, если направление не проходит проверку
    (или обратного груза нет — тогда ``has_return = False``)."""

    forward: LegPlan | None
    ret: LegPlan | None
    has_return: bool
    findings: list[Finding]

    @property
    def ok(self) -> bool:
        return self.forward is not None and (self.ret is not None or not self.has_return)

    @property
    def cycles(self) -> int | None:
        """``max(trips_fwd, trips_ret)``; ``None``, если груз не проходит проверку."""
        if not self.ok or self.forward is None:
            return None
        return max(self.forward.trips, self.ret.trips if self.ret else 0)


def plan_leg(cargo: LegCargo, payload_kg: float, direction: str) -> LegPlan | Finding:
    """Одно направление по §7.2. ``direction`` — ``forward`` | ``return``."""
    n = cargo.units
    total = cargo.weight_kg
    unit_kg = total / n
    is_fwd = direction == "forward"
    what = "прямого груза" if is_fwd else "обратного груза"
    places = fmt_count(n, "место", "места", "мест")

    if not _leq(unit_kg, payload_kg):
        return finding(
            "unit_overweight" if is_fwd else "unit_overweight_return",
            "fail",
            f"Неделимое место {what} весит {fmt_kg(unit_kg)} при пределе {fmt_kg(payload_kg)}",
            direction=direction, unit_kg=unit_kg, units=n, weight_kg=total, payload_kg=payload_kg,
        )
    if _leq(total, payload_kg):
        return LegPlan(units=n, weight_kg=total, unit_kg=unit_kg, per_trip=n, trips=1)
    if not cargo.divisible:
        return finding(
            "overweight_forward" if is_fwd else "overweight_return",
            "fail",
            f"Груз {what} {fmt_kg(total)} ({places}) делить нельзя, а предел за рейс — {fmt_kg(payload_kg)}",
            direction=direction, weight_kg=total, units=n, payload_kg=payload_kg,
        )
    per_trip = max(1, math.floor(payload_kg * n / total * (1 + REL_EPS)))
    per_trip = min(per_trip, n)
    trips = math.ceil(n / per_trip)
    return LegPlan(units=n, weight_kg=total, unit_kg=unit_kg, per_trip=per_trip, trips=trips)


def check_cargo(forward: LegCargo, return_cargo: LegCargo | None, payload_kg: float) -> CargoPlan:
    """Масса проверяется по каждому плечу отдельно: прямой груз снимается до погрузки обратного."""
    findings: list[Finding] = []
    fwd = plan_leg(forward, payload_kg, "forward")
    if isinstance(fwd, Finding):
        findings.append(fwd)
        fwd_plan = None
    else:
        fwd_plan = fwd
    ret_plan: LegPlan | None = None
    if return_cargo is not None:
        ret = plan_leg(return_cargo, payload_kg, "return")
        if isinstance(ret, Finding):
            findings.append(ret)
        else:
            ret_plan = ret
    return CargoPlan(forward=fwd_plan, ret=ret_plan, has_return=return_cargo is not None, findings=findings)


# ---------------------------------------------------------------------------
# Площадки, дальность, зарядка (дрон)
# ---------------------------------------------------------------------------


def check_pads(pad_origin: Tri, pad_destination: Tri, origin: Point, destination: Point) -> list[Finding]:
    out: list[Finding] = []
    for side, value, point in (("origin", pad_origin, origin), ("destination", pad_destination, destination)):
        where = "в пункте отправления" if side == "origin" else "в пункте назначения"
        if value == "no":
            out.append(finding(
                f"pad_unavailable_{side}",  # type: ignore[arg-type]
                "fail",
                f"{point.name}: площадки взлёта и посадки {where} нет",
                point_id=point.id, value=value,
            ))
        elif value == "unknown":
            out.append(finding(
                f"pad_unknown_{side}",  # type: ignore[arg-type]
                "insufficient",
                f"{point.name}: наличие площадки взлёта и посадки {where} неизвестно",
                point_id=point.id, value=value,
            ))
    return out


@dataclass(frozen=True)
class RangeCheck:
    usable_m: float
    site_charge_needed: bool
    findings: list[Finding]


def usable_range_m(vehicle: Vehicle, range_factor: float) -> float:
    """``range_km × reserve_factor × factors.drone_range`` в метрах."""
    if vehicle.range_km is None or vehicle.reserve_factor is None:
        raise ValueError(f"У дрона {vehicle.id} не задана дальность или запас дальности")
    return units.km_to_m(vehicle.range_km) * vehicle.reserve_factor * range_factor


def check_range(leg_m: float, vehicle: Vehicle, range_factor: float, charging_site: Tri) -> RangeCheck:
    """Таблица «Дальность» §7.3."""
    usable = usable_range_m(vehicle, range_factor)
    roundtrip = 2 * leg_m
    data = {
        "leg_m": leg_m, "roundtrip_m": roundtrip, "usable_m": usable, "range_km": vehicle.range_km,
        "reserve_factor": vehicle.reserve_factor, "weather_factor": range_factor, "charging_site": charging_site,
    }
    basis = (
        f"дальность {fmt_plain(vehicle.range_km or 0)} км × запас {fmt_ratio(vehicle.reserve_factor or 0)}"
        f" × погода {fmt_ratio(range_factor)}"
    )
    if not _leq(leg_m, usable):
        return RangeCheck(usable, False, [finding(
            "range_exceeded_leg", "fail",
            f"Плечо {fmt_km(leg_m)} длиннее доступной дальности {fmt_km(usable)} ({basis})",
            **data,
        )])
    if _leq(roundtrip, usable):
        return RangeCheck(usable, False, [])
    head = f"Туда-обратно {fmt_km(roundtrip)} при доступных {fmt_km(usable)}"
    if charging_site == "yes":
        charge = vehicle.site_charge_min
        if charge is None:
            raise ValueError(f"У дрона {vehicle.id} не задана длительность зарядки на площадке")
        return RangeCheck(usable, True, [finding(
            "site_charging_used", "info",
            f"{head}: в каждом цикле зарядка на площадке {fmt_plain(charge)} мин",
            site_charge_min=charge, **data,
        )])
    if charging_site == "no":
        return RangeCheck(usable, False, [finding(
            "range_exceeded_roundtrip_no_charging", "fail", f"{head}; зарядки на площадке нет", **data,
        )])
    return RangeCheck(usable, False, [finding(
        "site_charging_unknown", "insufficient", f"{head}; зарядка на площадке неизвестна", **data,
    )])


def check_base_charging(cycles: int, charging_base: Tri) -> list[Finding]:
    """Только при ``cycles > 1``: между циклами нужна зарядка (замена батареи) на базе."""
    if cycles <= 1 or charging_base == "yes":
        return []
    n = fmt_count(cycles, "цикл", "цикла", "циклов")
    if charging_base == "no":
        return [finding(
            "base_charging_missing", "fail", f"{n}: между циклами нужна зарядка на базе, а её нет",
            cycles=cycles, charging_base=charging_base,
        )]
    return [finding(
        "base_charging_unknown", "insufficient",
        f"{n}: между циклами нужна зарядка на базе, а её наличие неизвестно",
        cycles=cycles, charging_base=charging_base,
    )]


# ---------------------------------------------------------------------------
# Погода (дрон, вертолёт)
# ---------------------------------------------------------------------------


def _fmt_temp(c: float) -> str:
    return f"{_num(c, 1, strip=True)} °C"


def _fmt_ms(v: float) -> str:
    return f"{_num(v, 1, strip=True)} м/с"


def check_weather(weather: Weather, limits: WeatherLimits | None, near_ratio: float) -> list[Finding]:
    """Четыре параметра; предел ``null`` → ``insufficient``; превышение → ``fail``; близко → ``risk``.

    ``limits = None`` — у вида транспорта нет погодных пределов (автомобиль): проверок нет.
    """
    if limits is None:
        return []
    out: list[Finding] = []

    def missing(parameter: str, title: str, value: Any, shown: str) -> None:
        out.append(finding(
            "weather_limit_missing", "insufficient",
            f"Предел аппарата «{title}» не задан, а {shown}: проверить нельзя",
            parameter=parameter, value=value, limit=None,
        ))

    # Ветер
    wind, wind_max = weather.wind_ms, limits.wind_max_ms
    if wind_max is None:
        missing("wind_ms", "ветер", wind, f"ветер {_fmt_ms(wind)}")
    elif wind > wind_max:
        out.append(finding(
            "weather_limit_exceeded", "fail", f"Ветер {_fmt_ms(wind)} превышает предел {_fmt_ms(wind_max)}",
            parameter="wind_ms", value=wind, limit=wind_max,
        ))
    elif _leq(near_ratio * wind_max, wind):
        out.append(finding(
            "weather_near_limit", "risk", f"Ветер {_fmt_ms(wind)} близко к пределу {_fmt_ms(wind_max)}",
            parameter="wind_ms", value=wind, limit=wind_max,
        ))

    # Температура
    temp, temp_min = weather.temperature_c, limits.temp_min_c
    if temp_min is None:
        missing("temperature_c", "минимальная температура", temp, f"температура {_fmt_temp(temp)}")
    elif temp < temp_min:
        out.append(finding(
            "weather_limit_exceeded", "fail", f"Температура {_fmt_temp(temp)} ниже предела {_fmt_temp(temp_min)}",
            parameter="temperature_c", value=temp, limit=temp_min,
        ))
    elif temp < temp_min + NEAR_TEMPERATURE_MARGIN_C:
        out.append(finding(
            "weather_near_limit", "risk", f"Температура {_fmt_temp(temp)} близко к пределу {_fmt_temp(temp_min)}",
            parameter="temperature_c", value=temp, limit=temp_min,
        ))

    # Видимость
    vis, vis_min = weather.visibility_m, limits.visibility_min_m
    if vis_min is None:
        missing("visibility_m", "минимальная видимость", vis, f"видимость {fmt_m(vis)}")
    elif vis < vis_min:
        out.append(finding(
            "weather_limit_exceeded", "fail", f"Видимость {fmt_m(vis)} ниже предела {fmt_m(vis_min)}",
            parameter="visibility_m", value=vis, limit=vis_min,
        ))
    elif _leq(vis * near_ratio, vis_min):
        out.append(finding(
            "weather_near_limit", "risk", f"Видимость {fmt_m(vis)} близко к пределу {fmt_m(vis_min)}",
            parameter="visibility_m", value=vis, limit=vis_min,
        ))

    # Осадки: значимы, только если они есть
    prec, prec_max = weather.precipitation, limits.precipitation_max
    prec_name = PRECIPITATION_NAMES[prec]
    if prec != "none":
        if prec_max is None:
            missing("precipitation", "осадки", prec, f"осадки «{prec_name}»")
        elif PRECIPITATION_ORDER[prec] > PRECIPITATION_ORDER[prec_max]:
            out.append(finding(
                "weather_limit_exceeded", "fail",
                f"Осадки «{prec_name}» сильнее допустимых «{PRECIPITATION_NAMES[prec_max]}»",
                parameter="precipitation", value=prec, limit=prec_max,
            ))
        elif prec == prec_max:
            out.append(finding(
                "weather_near_limit", "risk", f"Осадки «{prec_name}» — на пределе допустимых",
                parameter="precipitation", value=prec, limit=prec_max,
            ))
    return out


# ---------------------------------------------------------------------------
# Тарифы, дорожный маршрут, связь
# ---------------------------------------------------------------------------


def check_tariffs(tariffs: Tariffs) -> list[Finding]:
    """Любой тариф ``null`` → стоимость ``null``; ``info`` на каждый отсутствующий тариф. На статус не влияет."""
    out: list[Finding] = []
    for field, title in TARIFF_NAMES.items():
        if getattr(tariffs, field) is None:
            out.append(finding(
                "tariff_missing", "info", f"Тариф «{title}» не задан: стоимость перевозки — нет данных",
                tariff=field,
            ))
    return out


ROAD_NOT_FOUND = "Маршрут по дорогам не найден"


def check_road_route(road: RoadRoute) -> list[Finding]:
    """Автомобиль: расстояние только по дорожному маршруту; по прямой не подставляется никогда."""
    if road.status == "ok" and road.distance_m is not None:
        return []
    data: dict[str, Any] = {
        "status": road.status, "snap_origin_m": road.snap_origin_m, "snap_destination_m": road.snap_destination_m,
    }
    if road.status == "snap_too_far":
        snaps = [s for s in (road.snap_origin_m, road.snap_destination_m) if s is not None]
        detail = f": ближайшая дорога в {fmt_km(max(snaps))} от пункта" if snaps else ": пункт далеко от дорог"
        return [finding("road_snap_too_far", "insufficient", ROAD_NOT_FOUND + detail, **data)]
    if road.status == "not_found":
        return [finding(
            "road_route_not_found", "insufficient", ROAD_NOT_FOUND + ": дорожная сеть не связывает пункты", **data,
        )]
    return [finding(
        "road_route_unavailable", "insufficient",
        ROAD_NOT_FOUND + ": сервис маршрутов недоступен, длина дороги неизвестна", **data,
    )]


def check_comms(air_route: AirRoute, connectivity: Connectivity) -> list[Finding]:
    """Риски связи (дрон): участки в модельных зонах без связи; неизвестная связь."""
    out: list[Finding] = []
    d = air_route.distance_m
    segments = [
        {
            "zone_id": s.zone_id, "from_fraction": s.from_fraction, "to_fraction": s.to_fraction,
            "from_m": s.from_fraction * d, "to_m": s.to_fraction * d,
        }
        for s in air_route.comm_segments
    ]
    if segments:
        parts = "; ".join(
            f"{_num(s['from_fraction'] * 100, 1, strip=False)}–{_num(s['to_fraction'] * 100, 1, strip=False)} % пути "
            f"({fmt_km(s['from_m'])} – {fmt_km(s['to_m'])})"
            for s in segments
        )
        out.append(finding(
            "comms_gap", "risk", f"Маршрут пересекает модельную зону без связи: {parts}", segments=segments,
        ))
    elif connectivity == "partial":
        out.append(finding(
            "comms_gap", "risk", "Связь на маршруте частичная: возможны участки без связи", segments=[],
        ))
    if connectivity == "unknown":
        out.append(finding(
            "comms_unknown", "risk", "Связь на маршруте неизвестна: покрытие в районе не оценивалось",
            connectivity=connectivity,
        ))
    return out
