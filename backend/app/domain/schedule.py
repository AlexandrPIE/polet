"""Расписание циклов (ARCHITECTURE §7.4). Чистые функции.

Время — секунды от момента планирования (``t = 0``). Циклы идут последовательно, наземные операции
внутри цикла — тоже последовательно. Обратный груз забирается при первой возможности, даже если его
нужно ждать. Перевод единиц — только через ``app.units``.
"""

from dataclasses import dataclass

from app import units
from app.domain.checks import LegPlan, finding, fmt_cycles, fmt_min
from app.domain.models import Finding, LegCargo, Phase, PhaseKind, Vehicle

TIME_EPS_S = 1e-3
"""Допуск сравнения моментов: время плеча — частное длины и скорости, поэтому передача «ровно в срок»
может отличаться от срока на микросекунды. Опоздание меньше миллисекунды считается нулевым."""


@dataclass(frozen=True)
class CycleTiming:
    """Цикл без стоимости: стоимость добавляет ``costs``."""

    index: int
    forward_units: int
    forward_kg: float
    return_units: int
    return_kg: float
    phases: list[Phase]
    forward_delivered_s: float | None
    site_departure_s: float
    landed_s: float
    return_delivered_s: float | None
    start_s: float
    end_s: float
    distance_m: float

    @property
    def duration_s(self) -> float:
        return self.end_s - self.start_s

    def phase_total_s(self, kind: PhaseKind) -> float:
        return sum(p.end_s - p.start_s for p in self.phases if p.kind == kind)


@dataclass(frozen=True)
class LegTiming:
    """Параметры времени для одного вида транспорта: длина плеча, скорость и длительности операций, в секундах."""

    leg_m: float
    speed_mps: float
    prep_s: float
    unload_s: float
    load_s: float
    handover_s: float
    service_s: float
    site_charge_s: float | None
    """``None`` — зарядка на площадке не нужна; иначе — в каждый цикл добавляется фаза ``site_charge``."""

    @property
    def travel_s(self) -> float:
        return self.leg_m / self.speed_mps

    @classmethod
    def from_vehicle(cls, vehicle: Vehicle, leg_m: float, speed_kmh: float, site_charge: bool) -> "LegTiming":
        site_charge_s: float | None = None
        if site_charge:
            if vehicle.site_charge_min is None:
                raise ValueError(f"У транспорта {vehicle.id} не задана длительность зарядки на площадке")
            site_charge_s = units.min_to_s(vehicle.site_charge_min)
        return cls(
            leg_m=leg_m,
            speed_mps=units.kmh_to_mps(speed_kmh),
            prep_s=units.min_to_s(vehicle.prep_min),
            unload_s=units.min_to_s(vehicle.unload_min),
            load_s=units.min_to_s(vehicle.load_min),
            handover_s=units.min_to_s(vehicle.handover_min),
            service_s=units.min_to_s(vehicle.service_min),
            site_charge_s=site_charge_s,
        )


class _Clock:
    def __init__(self, start_s: float) -> None:
        self.t = start_s
        self.phases: list[Phase] = []

    def run(self, kind: PhaseKind, duration_s: float) -> Phase:
        phase = Phase(kind=kind, start_s=self.t, end_s=self.t + duration_s)
        self.phases.append(phase)
        self.t = phase.end_s
        return phase

    def wait_until(self, kind: PhaseKind, moment_s: float) -> Phase | None:
        if moment_s - self.t <= TIME_EPS_S:
            return None
        return self.run(kind, moment_s - self.t)


def build_cycles(
    timing: LegTiming,
    forward: LegCargo,
    forward_plan: LegPlan,
    return_cargo: LegCargo | None,
    return_plan: LegPlan | None,
) -> list[CycleTiming]:
    """Последовательные циклы по шагам 1–9 §7.4. Число циклов — ``max(trips_fwd, trips_ret)``."""
    trips_ret = return_plan.trips if return_plan else 0
    cycles_count = max(forward_plan.trips, trips_ret)
    out: list[CycleTiming] = []
    t = 0.0
    for i in range(cycles_count):
        clock = _Clock(t)
        fwd_units = forward_plan.units_in_trip(i)
        ret_units = return_plan.units_in_trip(i) if return_plan else 0

        clock.run("prep", timing.prep_s)
        if fwd_units > 0:
            clock.wait_until("wait_forward", forward.ready_s)
        clock.run("outbound", timing.travel_s)
        forward_delivered_s: float | None = None
        if fwd_units > 0:
            forward_delivered_s = clock.run("unload", timing.unload_s).end_s
        if timing.site_charge_s is not None:
            clock.run("site_charge", timing.site_charge_s)
        if ret_units > 0 and return_cargo is not None:
            clock.wait_until("wait_return", return_cargo.ready_s)
            clock.run("load", timing.load_s)
        inbound = clock.run("inbound", timing.travel_s)
        return_delivered_s: float | None = None
        if ret_units > 0:
            return_delivered_s = clock.run("handover", timing.handover_s).end_s
        end = clock.run("service", timing.service_s).end_s

        out.append(CycleTiming(
            index=i + 1,
            forward_units=fwd_units,
            forward_kg=fwd_units * forward_plan.unit_kg,
            return_units=ret_units,
            return_kg=ret_units * return_plan.unit_kg if return_plan else 0.0,
            phases=clock.phases,
            forward_delivered_s=forward_delivered_s,
            site_departure_s=inbound.start_s,
            landed_s=inbound.end_s,
            return_delivered_s=return_delivered_s,
            start_s=t,
            end_s=end,
            distance_m=2 * timing.leg_m,
        ))
        t = end
    return out


@dataclass(frozen=True)
class ScheduleSummary:
    """Итоги расписания (§7.4)."""

    first_forward_delivery_s: float
    last_forward_delivery_s: float
    return_pickup_s: float | None
    return_wait_s: float
    forward_wait_s: float
    return_delivered_s: float | None
    returned_to_base_s: float
    completed_s: float


def summarize(cycles: list[CycleTiming]) -> ScheduleSummary:
    if not cycles:
        raise ValueError("Расписание без циклов")
    deliveries = [c.forward_delivered_s for c in cycles if c.forward_delivered_s is not None]
    if not deliveries:
        raise ValueError("В расписании нет доставки прямого груза")
    loads = [p.start_s for c in cycles for p in c.phases if p.kind == "load"]
    returned = [c.return_delivered_s for c in cycles if c.return_delivered_s is not None]
    return ScheduleSummary(
        first_forward_delivery_s=deliveries[0],
        last_forward_delivery_s=deliveries[-1],
        return_pickup_s=loads[0] if loads else None,
        return_wait_s=sum(c.phase_total_s("wait_return") for c in cycles),
        forward_wait_s=sum(c.phase_total_s("wait_forward") for c in cycles),
        return_delivered_s=returned[-1] if returned else None,
        returned_to_base_s=cycles[-1].landed_s,
        completed_s=cycles[-1].end_s,
    )


@dataclass(frozen=True)
class DeadlineStatus:
    met: bool | None
    late_s: float | None


def deadline_status(delivered_s: float | None, deadline_s: float | None) -> DeadlineStatus:
    """Срок по передаче последнего места груза. Нет срока или груза — оба поля ``None``.

    ``deadline_s`` может быть ≤ 0 (срок истёк до старта) — тогда опоздание считается от него же.
    """
    if delivered_s is None or deadline_s is None:
        return DeadlineStatus(met=None, late_s=None)
    late = delivered_s - deadline_s
    if late <= TIME_EPS_S:
        return DeadlineStatus(met=True, late_s=0.0)
    return DeadlineStatus(met=False, late_s=late)


# ---------------------------------------------------------------------------
# Риски по расписанию (§7.3, «Риски»): на статус не влияют
# ---------------------------------------------------------------------------


def _late_message(what: str, delivered_s: float, deadline_s: float, late_s: float) -> str:
    if deadline_s <= 0:
        return (
            f"Срок {what} истёк до начала планирования: передача последнего места через {fmt_min(delivered_s)},"
            f" опоздание {fmt_min(late_s)}"
        )
    return (
        f"Последнее место {what} передаётся через {fmt_min(delivered_s)} при сроке {fmt_min(deadline_s)}:"
        f" опоздание {fmt_min(late_s)}"
    )


def schedule_findings(
    cycles: list[CycleTiming],
    summary: ScheduleSummary,
    forward: LegCargo,
    return_cargo: LegCargo | None,
    forward_deadline: DeadlineStatus,
    return_deadline: DeadlineStatus,
) -> list[Finding]:
    """``forward_wait``, ``return_wait``, ``deadline_missed``, ``return_deadline_missed``, ``empty_return``."""
    out: list[Finding] = []

    if summary.forward_wait_s > 0:
        out.append(finding(
            "forward_wait", "risk",
            f"Прямой груз готов к отправке через {fmt_min(forward.ready_s)}: ожидание {fmt_min(summary.forward_wait_s)}"
            " перед отправлением",
            wait_s=summary.forward_wait_s, ready_s=forward.ready_s,
        ))

    if summary.return_wait_s > 0 and return_cargo is not None:
        wait_cycles = [c.index for c in cycles if c.phase_total_s("wait_return") > 0]
        first_wait = wait_cycles[0]
        delayed = [c.index for c in cycles if c.index > first_wait and c.forward_units > 0]
        where = f"в цикле {first_wait}" if len(wait_cycles) == 1 else f"в циклах {fmt_cycles(wait_cycles)}"
        if delayed:
            effect = f"; передача прямого груза в циклах {fmt_cycles(delayed)} сдвигается"
        else:
            effect = "; передачу прямого груза не задерживает"
        out.append(finding(
            "return_wait", "risk",
            f"Обратный груз готов через {fmt_min(return_cargo.ready_s)}: ожидание {fmt_min(summary.return_wait_s)}"
            f" {where}{effect}",
            wait_s=summary.return_wait_s, wait_min=units.s_to_min(summary.return_wait_s),
            ready_s=return_cargo.ready_s, cycles=wait_cycles, delayed_forward_cycles=delayed,
        ))

    if forward_deadline.met is False and forward.deadline_s is not None and forward_deadline.late_s is not None:
        out.append(finding(
            "deadline_missed", "risk",
            _late_message("прямого груза", summary.last_forward_delivery_s, forward.deadline_s, forward_deadline.late_s),
            delivered_s=summary.last_forward_delivery_s, deadline_s=forward.deadline_s,
            late_s=forward_deadline.late_s,
        ))

    if (
        return_deadline.met is False and return_cargo is not None and return_cargo.deadline_s is not None
        and summary.return_delivered_s is not None and return_deadline.late_s is not None
    ):
        out.append(finding(
            "return_deadline_missed", "risk",
            _late_message("обратного груза", summary.return_delivered_s, return_cargo.deadline_s,
                          return_deadline.late_s),
            delivered_s=summary.return_delivered_s, deadline_s=return_cargo.deadline_s,
            late_s=return_deadline.late_s,
        ))

    empty = [c.index for c in cycles if c.return_units == 0]
    if empty:
        if return_cargo is None:
            message = "Обратное плечо порожнее: обратного груза нет"
        else:
            message = f"Обратное плечо порожнее в циклах {fmt_cycles(empty)}: обратный груз уже вывезен"
            if len(empty) == 1:
                message = f"Обратное плечо порожнее в цикле {empty[0]}: обратный груз уже вывезен"
        out.append(finding("empty_return", "risk", message, cycles=empty))
    return out
