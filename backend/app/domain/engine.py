"""Расчётное ядро, формула 1.0.0 (ARCHITECTURE §7).

``calculate(resolved)`` — чистая функция без ввода-вывода: для каждого из трёх видов транспорта выполняет
проверки (§7.1–7.3), и только при статусе «проходит» (D12) — расписание (§7.4), стоимость (§7.5) и простой
(§7.6); затем сравнение, рекомендация и порог ставки (§7.7). Единственное внешнее значение — момент
``calculated_at``: по умолчанию «сейчас» (UTC), в тестах задаётся явно.
"""

from datetime import UTC, datetime

from app.domain import checks, costs, schedule
from app.domain.models import (
    CalculationResult,
    Cycle,
    Finding,
    Mode,
    ResolvedParams,
    Vehicle,
    VehicleResult,
    VehicleResults,
    Weather,
)

FORMULA_VERSION = "1.1.0"

ASSUMPTIONS: tuple[str, ...] = (
    "Все характеристики транспорта, тарифы, погода и инфраструктура — модельные значения. "
    "Проверка модели не является допуском к полёту.",
    "Каждый вид транспорта представлен одним средством; циклы выполняются последовательно, "
    "каждый цикл завершается возвратом на базу, в том числе порожним.",
    "Наземные операции (подготовка, передача, зарядка, ожидание и погрузка груза, обслуживание) выполняются "
    "последовательно; параллельное выполнение не допускается.",
    "Обратный груз забирается при первой возможности, даже если его приходится ждать. Ожидание на раннем цикле "
    "сдвигает последующие циклы, в том числе передачу оставшихся частей прямого груза.",
    "Груз тяжелее предела за рейс везётся частями, только если его можно делить: на наименьшее число равных "
    "по массе частей, каждая не тяжелее предела; одна часть — один рейс. Неделимый груз едет целиком.",
    "Масса проверяется по каждому плечу отдельно: на площадке прямой груз снимается до погрузки обратного.",
    "Время в пути = длина плеча / средняя скорость с погодным коэффициентом; разгон, набор высоты и манёвры "
    "не учитываются.",
    "Дрон и вертолёт летят по модельной воздушной линии; автомобиль — только по найденному дорожному маршруту, "
    "расстояние по прямой для него не подставляется.",
    "У автомобиля погодных пределов в модели нет: погода влияет на него только коэффициентом скорости.",
    "Зарядка (замена батареи) дрона на базе входит в обслуживание после цикла.",
    "Стоимость цикла = выезд + ₽/км × пробег туда и обратно + ₽/ч × длительность цикла от начала подготовки "
    "до конца обслуживания.",
    "Производство простаивает с момента планирования до передачи последней части прямого груза; ремонт "
    "ограничен только ожиданием детали; нужен весь груз. Ожидание и перевозка обратного груза после "
    "этого момента потери не увеличивают.",
    "Минуты простоя округляются вверх до целых; это единственное округление внутри расчёта.",
    "Срок каждого груза сравнивается с передачей его последней части.",
    "Показатели времени и стоимости выводятся только для транспорта, который проходит проверку модели.",
)


def _speed_factor(mode: Mode, weather: Weather) -> float:
    f = weather.factors
    return {"drone": f.drone_speed, "car": f.car_speed, "helicopter": f.helicopter_speed}[mode]


def _vehicle(resolved: ResolvedParams, mode: Mode) -> Vehicle:
    return getattr(resolved.vehicles, mode)


def _downtime_findings(resolved: ResolvedParams) -> list[Finding]:
    if resolved.downtime_applies and resolved.downtime_rate_rub_per_min is None:
        return [checks.finding(
            "downtime_rate_unknown", "info", "Ставка простоя неизвестна: потери от простоя — нет данных",
        )]
    return []


def _not_passing(
    mode: Mode, vehicle: Vehicle, status: str, findings: list[Finding], leg_m: float | None,
    speed_kmh: float, usable_m: float | None,
) -> VehicleResult:
    """Статус «не проходит» или «недостаточно данных»: показатели — ``null`` (D12)."""
    return VehicleResult(
        mode=mode, vehicle_id=vehicle.id, status=status,  # type: ignore[arg-type]
        findings=findings, route_distance_m=leg_m, effective_speed_kmh=speed_kmh, usable_range_m=usable_m,
        cycles_count=None, cycles=None,
        first_forward_delivery_s=None, last_forward_delivery_s=None,
        return_pickup_s=None, return_wait_s=None, return_delivered_s=None,
        returned_to_base_s=None, completed_s=None,
        cost_total_rub=None, cost_per_unit_rub=None, load_factor_forward=None, load_factor_return=None,
        deadline_met=None, forward_late_s=None, return_deadline_met=None, return_late_s=None,
        downtime=None, total_with_downtime_rub=None, vs_car=None,
    )


def evaluate_vehicle(resolved: ResolvedParams, mode: Mode) -> VehicleResult:
    """Шаги 7.1–7.6 для одного вида транспорта (без ``vs_car``)."""
    vehicle = _vehicle(resolved, mode)
    weather = resolved.scenario.weather
    infra = resolved.scenario.infrastructure
    speed_kmh = vehicle.speed_kmh * _speed_factor(mode, weather)
    findings: list[Finding] = []

    # 7.2 Груз
    cargo = checks.check_cargo(resolved.forward, resolved.return_cargo, vehicle.payload_kg)
    findings += cargo.findings

    # 7.1 Маршрут
    leg_m: float | None
    if mode == "car":
        road_findings = checks.check_road_route(resolved.road_route)
        findings += road_findings
        leg_m = resolved.road_route.distance_m if not road_findings else None
    elif mode == "drone":
        leg_m = resolved.drone_air_route.distance_m
    else:
        leg_m = resolved.air_route.distance_m

    # 7.3 Площадки, дальность, зарядка (дрон)
    site_charge = False
    usable_m: float | None = None
    if mode == "drone":
        findings += checks.check_pads(infra.pad_origin, infra.pad_destination, resolved.origin, resolved.destination)
        assert leg_m is not None
        rng = checks.check_range(leg_m, vehicle, weather.factors.drone_range, infra.charging_site)
        usable_m, site_charge = rng.usable_m, rng.site_charge_needed
        findings += rng.findings
        if cargo.cycles is not None:
            findings += checks.check_base_charging(cargo.cycles, infra.charging_base)

    # 7.3 Погода (дрон, вертолёт), тарифы (все), связь (дрон)
    if mode in ("drone", "helicopter"):
        findings += checks.check_weather(weather, vehicle.weather_limits, resolved.near_limit_ratio)
    findings += checks.check_tariffs(vehicle.tariffs)
    if mode == "drone":
        findings += checks.check_comms(resolved.drone_air_route, infra.connectivity)

    status = checks.status_of(findings)
    if status != "pass" or leg_m is None or cargo.forward is None or cargo.cycles is None:
        findings += _downtime_findings(resolved)
        return _not_passing(mode, vehicle, status, findings, leg_m, speed_kmh, usable_m)

    # 7.4 Расписание
    timing = schedule.LegTiming.from_vehicle(vehicle, leg_m, speed_kmh, site_charge)
    timeline = schedule.build_cycles(timing, resolved.forward, cargo.forward, resolved.return_cargo, cargo.ret)
    summary = schedule.summarize(timeline)
    fwd_deadline = schedule.deadline_status(summary.last_forward_delivery_s, resolved.forward.deadline_s)
    ret_deadline = schedule.deadline_status(
        summary.return_delivered_s, resolved.return_cargo.deadline_s if resolved.return_cargo else None
    )
    findings += schedule.schedule_findings(
        timeline, summary, resolved.forward, resolved.return_cargo, fwd_deadline, ret_deadline
    )

    # 7.5 Стоимость
    cycle_costs = [costs.cycle_cost_rub(vehicle.tariffs, c.distance_m, c.duration_s) for c in timeline]
    total = costs.cost_total_rub(cycle_costs)
    cycles = [
        Cycle(
            index=c.index, forward_units=c.forward_units, forward_kg=c.forward_kg,
            return_units=c.return_units, return_kg=c.return_kg, phases=c.phases,
            forward_delivered_s=c.forward_delivered_s, site_departure_s=c.site_departure_s, landed_s=c.landed_s,
            return_delivered_s=c.return_delivered_s, end_s=c.end_s, distance_m=c.distance_m, cost_rub=cost,
        )
        for c, cost in zip(timeline, cycle_costs, strict=True)
    ]

    # 7.6 Простой
    findings += _downtime_findings(resolved)
    dt = costs.downtime(resolved.downtime_applies, resolved.downtime_rate_rub_per_min, summary.last_forward_delivery_s)

    capacity_kg = len(cycles) * vehicle.payload_kg
    return_kg = resolved.return_cargo.weight_kg if resolved.return_cargo else 0.0
    return VehicleResult(
        mode=mode, vehicle_id=vehicle.id, status="pass", findings=findings,
        route_distance_m=leg_m, effective_speed_kmh=speed_kmh, usable_range_m=usable_m,
        cycles_count=len(cycles), cycles=cycles,
        first_forward_delivery_s=summary.first_forward_delivery_s,
        last_forward_delivery_s=summary.last_forward_delivery_s,
        return_pickup_s=summary.return_pickup_s,
        return_wait_s=summary.return_wait_s,
        return_delivered_s=summary.return_delivered_s,
        returned_to_base_s=summary.returned_to_base_s,
        completed_s=summary.completed_s,
        cost_total_rub=total,
        cost_per_unit_rub=costs.cost_per_unit_rub(total, resolved.forward.units),
        load_factor_forward=resolved.forward.weight_kg / capacity_kg,
        load_factor_return=return_kg / capacity_kg,
        deadline_met=fwd_deadline.met, forward_late_s=fwd_deadline.late_s,
        return_deadline_met=ret_deadline.met, return_late_s=ret_deadline.late_s,
        downtime=dt,
        total_with_downtime_rub=costs.total_with_downtime_rub(total, dt.loss_rub),
        vs_car=None,
    )


def calculate(resolved: ResolvedParams, calculated_at: datetime | None = None) -> CalculationResult:
    """Чистая функция: разрешённые параметры → результат по трём видам транспорта.

    ``calculated_at`` — момент расчёта (по умолчанию — текущее время UTC); на числа не влияет.
    """
    results: dict[Mode, VehicleResult] = {m: evaluate_vehicle(resolved, m) for m in costs.MODE_ORDER}
    car = results["car"]
    for m in ("drone", "helicopter"):
        if results[m].status == "pass":
            results[m] = results[m].model_copy(update={"vs_car": costs.vs_car(results[m], car)})
    recommendation = costs.recommend(results)
    return CalculationResult(
        formula_version=FORMULA_VERSION,
        calculated_at=calculated_at if calculated_at is not None else datetime.now(UTC),
        resolved=resolved,
        vehicles=VehicleResults(drone=results["drone"], car=results["car"], helicopter=results["helicopter"]),
        recommendation=recommendation,
        break_even=costs.break_even(results["drone"], results["car"]),
        drone_advantage=costs.drone_advantage(results),
        downtime_vs_best=costs.downtime_vs_best(results, recommendation.mode),
        assumptions=list(ASSUMPTIONS),
    )
