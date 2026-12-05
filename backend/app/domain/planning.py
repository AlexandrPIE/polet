"""План рейса: от заявок к ядру, два варианта, сводки, кандидаты, подтверждение (ARCHITECTURE §15.4–15.6).

Чистые функции без ввода-вывода. Сервис (``services/plans.py``) загружает заявки и маршруты и передаёт сюда
функцию сборки входа ядра ``make_resolved(return_cargo)``: оба варианта плана (порожний возврат и возврат
с грузом) получаются одним и тем же вызовом с одинаковыми стартом, транспортом и условиями (D18), поэтому
повторный выбор кандидата ничего не накапливает.

Время ядра — секунды от старта плана; моменты сводок (``*_at``) — старт + секунды, со смещением ``+09:00``,
с точностью до секунды (сами длительности ``*_s`` не округляются).
"""

from collections.abc import Callable, Iterable, Sequence
from datetime import datetime, timedelta
import hashlib
import json
from typing import Any

from app.domain import checks, engine, queue, schedule
from app.domain.models import (
    CalculationResult,
    CandidateVerdict,
    CargoDirection,
    Finding,
    LegCargo,
    ManualReturn,
    Mode,
    PlanComparison,
    PlanConfirmability,
    PlanLateness,
    PlanSelection,
    PlanVariant,
    PlanVariantKind,
    PlanVariantSummary,
    Point,
    Request,
    RequestRow,
    ResolvedParams,
    ReturnCandidate,
    VehicleResult,
)

BLOCKING_SEVERITIES = frozenset({"fail", "insufficient"})
"""Причины, которые закрывают подтверждение: транспорт не проходит проверку или данных недостаточно."""

VERDICT_ORDER: dict[CandidateVerdict, int] = {"on_time": 0, "late": 1, "restricted": 2}

ORIGIN_NOT_BASE_MESSAGE = (
    "Транспорт базируется на базе. Заявку на вывоз с площадки включите обратным грузом в рейс с базы"
)

MakeResolved = Callable[[LegCargo | None], ResolvedParams]
"""Сборка входа ядра для заданного обратного груза (``None`` — порожний возврат); остальное зафиксировано."""


# ---------------------------------------------------------------------------
# Время
# ---------------------------------------------------------------------------


def seconds_between(start_at: datetime, moment: datetime) -> float:
    """``moment − start_at`` в секундах (может быть отрицательным)."""
    return (moment - start_at).total_seconds()


def at(start_at: datetime, offset_s: float) -> datetime:
    """Момент «старт плана + секунды расчёта», с точностью до секунды (шум вычислений с плавающей точкой
    вроде 1800,000008 с не попадает в ISO-строку)."""
    return start_at + timedelta(seconds=round(offset_s))


def _at_or_none(start_at: datetime, offset_s: float | None) -> datetime | None:
    return None if offset_s is None else at(start_at, offset_s)


# ---------------------------------------------------------------------------
# Заявки → грузы плеч (§15.4)
# ---------------------------------------------------------------------------


def _leg(
    *, request_id: int | None, name: str, units: int, weight_kg: float, divisible: bool, ready_at: datetime,
    deadline_at: datetime, start_at: datetime,
) -> LegCargo:
    return LegCargo(
        request_id=request_id,
        name=name,
        units=units,
        weight_kg=weight_kg,
        divisible=divisible,
        ready_s=max(0.0, seconds_between(start_at, ready_at)),
        deadline_s=seconds_between(start_at, deadline_at),
    )


def leg_from_request(request: Request, start_at: datetime) -> LegCargo:
    """Груз заявки: ``ready_s = max(0, ready_at − start_at)``, ``deadline_s = deadline_at − start_at`` (может быть ≤ 0)."""
    c = request.cargo
    return _leg(
        request_id=request.id, name=c.name, units=c.units, weight_kg=c.weight_kg, divisible=c.divisible,
        ready_at=request.ready_at, deadline_at=request.deadline_at, start_at=start_at,
    )


def leg_from_manual(manual: ManualReturn, start_at: datetime) -> LegCargo:
    """Ручной обратный груз: те же правила, заявки ещё нет (``request_id = null``)."""
    c = manual.cargo
    return _leg(
        request_id=None, name=c.name, units=c.units, weight_kg=c.weight_kg, divisible=c.divisible,
        ready_at=manual.ready_at, deadline_at=manual.deadline_at, start_at=start_at,
    )


def plan_blockers(origin: Point) -> list[Finding]:
    """Ограничение P0 (D21): рейс планируется только от точки с ролью «база»."""
    if origin.role == "base":
        return []
    return [checks.finding("plan_origin_not_base", "fail", ORIGIN_NOT_BASE_MESSAGE, origin_id=origin.id)]


def is_return_candidate(forward: Request, candidate: Request) -> bool:
    """Встречная открытая заявка Б → А: сопоставление только по id точек (лаборатория на базе — подразделение А)."""
    return (
        candidate.id != forward.id
        and candidate.state == "open"
        and candidate.origin_id == forward.destination_id
        and candidate.destination_id == forward.origin_id
    )


# ---------------------------------------------------------------------------
# Варианты и сводки (§15.6)
# ---------------------------------------------------------------------------


def calculate_variant(
    make_resolved: MakeResolved, return_cargo: LegCargo | None, calculated_at: datetime | None = None
) -> CalculationResult:
    """Один вариант: тот же вход ядра, отличается только обратный груз (``None`` — порожний возврат)."""
    return engine.calculate(make_resolved(return_cargo), calculated_at)


def compute_variants(
    make_resolved: MakeResolved, return_cargo: LegCargo | None, calculated_at: datetime | None = None
) -> tuple[CalculationResult, CalculationResult | None]:
    """Оба варианта одной функцией: порожний возврат и, если задан обратный груз, возврат с грузом."""
    empty = calculate_variant(make_resolved, None, calculated_at)
    with_return = None if return_cargo is None else calculate_variant(make_resolved, return_cargo, calculated_at)
    return empty, with_return


def vehicle_result(result: CalculationResult, mode: Mode) -> VehicleResult:
    vr: VehicleResult = getattr(result.vehicles, mode)
    return vr


def variant_summary(result: CalculationResult, mode: Mode, start_at: datetime) -> PlanVariantSummary | None:
    """Сводка выбранного транспорта в абсолютном времени; ``None``, если он не проходит проверку."""
    vr = vehicle_result(result, mode)
    if vr.status != "pass" or not vr.cycles:
        return None
    assert vr.last_forward_delivery_s is not None and vr.completed_s is not None and vr.downtime is not None
    if vr.forward_late_s is None:
        raise ValueError("У прямой заявки плана всегда есть срок: forward_late_s не может быть null")
    waits = [p for c in vr.cycles for p in c.phases if p.kind == "wait_return"]
    return PlanVariantSummary(
        cycles_count=len(vr.cycles),
        forward_delivered_at=at(start_at, vr.last_forward_delivery_s),
        forward_late_s=vr.forward_late_s,
        return_wait_s=vr.return_wait_s or 0.0,
        return_wait_from_at=at(start_at, waits[0].start_s) if waits else None,
        return_wait_to_at=at(start_at, waits[0].end_s) if waits else None,
        site_departure_at=at(start_at, vr.cycles[0].site_departure_s),
        return_delivered_at=_at_or_none(start_at, vr.return_delivered_s),
        return_late_s=vr.return_late_s,
        vehicle_free_at=at(start_at, vr.completed_s),
        cost_total_rub=vr.cost_total_rub,
        downtime=vr.downtime,
        total_with_downtime_rub=vr.total_with_downtime_rub,
    )


def make_variant(kind: PlanVariantKind, result: CalculationResult, mode: Mode, start_at: datetime) -> PlanVariant:
    return PlanVariant(kind=kind, result=result, summary=variant_summary(result, mode, start_at))


def _diff(a: float | None, b: float | None) -> float | None:
    return None if a is None or b is None else a - b


def compare(empty: PlanVariant, with_return: PlanVariant, mode: Mode) -> PlanComparison | None:
    """«С грузом» минус «порожний», со знаком; только когда обе сводки есть. Неизвестная стоимость → ``null``.

    Разности — по секундам расчёта (не по округлённым до секунды моментам сводок)."""
    if empty.summary is None or with_return.summary is None:
        return None
    e, w = vehicle_result(empty.result, mode), vehicle_result(with_return.result, mode)
    return PlanComparison(
        cost_diff_rub=_diff(w.cost_total_rub, e.cost_total_rub),
        occupancy_diff_s=_diff(w.completed_s, e.completed_s),
        forward_delivery_diff_s=_diff(w.last_forward_delivery_s, e.last_forward_delivery_s),
    )


# ---------------------------------------------------------------------------
# Кандидаты на обратный груз (§15.5)
# ---------------------------------------------------------------------------


def blocking_findings(vr: VehicleResult) -> list[Finding]:
    return [f for f in vr.findings if f.severity in BLOCKING_SEVERITIES]


def candidate_verdict(with_vr: VehicleResult, empty_vr: VehicleResult) -> CandidateVerdict:
    """``restricted`` — с грузом не проходит; ``late`` — обратный груз опаздывает или прямой опаздывает
    сильнее, чем при порожнем возврате; иначе ``on_time``."""
    if with_vr.status != "pass":
        return "restricted"
    if (with_vr.return_late_s or 0.0) > 0:
        return "late"
    if empty_vr.status == "pass" and empty_vr.forward_late_s is not None and with_vr.forward_late_s is not None:
        if with_vr.forward_late_s > empty_vr.forward_late_s + schedule.TIME_EPS_S:
            return "late"
    return "on_time"


def _late_reasons(vr: VehicleResult) -> list[Finding]:
    return [f for f in vr.findings if f.code in ("deadline_missed", "return_deadline_missed")]


def make_candidate(
    request: RequestRow, empty: CalculationResult, with_return: CalculationResult, mode: Mode, start_at: datetime
) -> ReturnCandidate:
    """Вердикт варианта «с грузом» для кандидата и разница с порожним вариантом того же транспорта."""
    with_vr = vehicle_result(with_return, mode)
    empty_vr = vehicle_result(empty, mode)
    verdict = candidate_verdict(with_vr, empty_vr)
    if verdict == "restricted":
        return ReturnCandidate(
            request=request, verdict=verdict, reasons=blocking_findings(with_vr),
            pickup_at=None, wait_s=None, delivered_at=None, late_s=None, cost_diff_rub=None, occupancy_diff_s=None,
        )
    empty_ok = empty_vr.status == "pass"
    return ReturnCandidate(
        request=request,
        verdict=verdict,
        reasons=_late_reasons(with_vr) if verdict == "late" else [],
        pickup_at=_at_or_none(start_at, with_vr.return_pickup_s),
        wait_s=with_vr.return_wait_s,
        delivered_at=_at_or_none(start_at, with_vr.return_delivered_s),
        late_s=with_vr.return_late_s,
        cost_diff_rub=_diff(with_vr.cost_total_rub, empty_vr.cost_total_rub) if empty_ok else None,
        occupancy_diff_s=_diff(with_vr.completed_s, empty_vr.completed_s) if empty_ok else None,
    )


def order_candidates(items: Iterable[ReturnCandidate]) -> list[ReturnCandidate]:
    """Сначала ``on_time``, затем ``late``, затем ``restricted``; внутри группы — порядок очереди."""
    return sorted(items, key=lambda c: (VERDICT_ORDER[c.verdict], queue.sort_key(c.request)))


# ---------------------------------------------------------------------------
# Подтверждение (§15.6)
# ---------------------------------------------------------------------------


def confirmability(
    variant: PlanVariant,
    mode: Mode,
    blockers: Sequence[Finding],
    *,
    forward_request_id: int,
    return_request_id: int | None,
) -> PlanConfirmability:
    """Подтверждение разрешено, когда выбранный транспорт в выбранном варианте проходит проверку и нет
    ограничений плана. Неизвестный тариф или ставка не блокируют. Опоздание не блокирует, но требует согласия."""
    vr = vehicle_result(variant.result, mode)
    all_blockers = [*blockers, *blocking_findings(vr)]
    lateness: list[PlanLateness] = []
    if vr.status == "pass":
        if (vr.forward_late_s or 0.0) > 0:
            lateness.append(PlanLateness(direction="forward", request_id=forward_request_id, late_s=vr.forward_late_s))
        if variant.kind == "with_return" and (vr.return_late_s or 0.0) > 0:
            lateness.append(PlanLateness(direction="return", request_id=return_request_id, late_s=vr.return_late_s))
    return PlanConfirmability(
        allowed=vr.status == "pass" and not all_blockers,
        blockers=all_blockers,
        lateness=lateness,
        requires_lateness_acceptance=bool(lateness),
    )


_DIRECTION_NAMES: dict[CargoDirection, str] = {"forward": "прямая", "return": "обратная"}


def lateness_message(lateness: Sequence[PlanLateness]) -> str:
    """«План с опозданием: заявка № 102 — на 3 мин. …»"""
    parts = []
    for item in lateness:
        who = f"заявка № {item.request_id}" if item.request_id is not None else "ручной обратный груз"
        parts.append(f"{who} ({_DIRECTION_NAMES[item.direction]}) — на {checks.fmt_min(item.late_s)}")
    return "План с опозданием: " + "; ".join(parts) + ". Чтобы подтвердить, примите опоздание явно"


def not_confirmable_message(blockers: Sequence[Finding]) -> str:
    reasons = "; ".join(f.message for f in blockers) or "транспорт не проходит проверку модели"
    return f"План нельзя подтвердить: {reasons}"


# ---------------------------------------------------------------------------
# Отпечаток и хэш тела
# ---------------------------------------------------------------------------


def canonical_json(data: Any) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def sha256_of(data: Any) -> str:
    return hashlib.sha256(canonical_json(data).encode("utf-8")).hexdigest()


def fingerprint(
    *,
    formula_version: str,
    selection: PlanSelection,
    vehicle_id: str,
    resolved: ResolvedParams,
    chosen: PlanVariant,
    mode: Mode,
) -> str:
    """SHA-256 канонического JSON: версия формулы, выбор с версиями заявок (``start_at`` заполнен), транспорт,
    условия (в выборе), длины маршрутов и сводка выбранного варианта (с его статусом и кодами причин)."""
    vr = vehicle_result(chosen.result, mode)
    data = {
        "formula_version": formula_version,
        "selection": selection.model_dump(mode="json"),
        "vehicle_id": vehicle_id,
        "air_distance_m": resolved.air_route.distance_m,
        "road": {"status": resolved.road_route.status, "distance_m": resolved.road_route.distance_m},
        "chosen": chosen.kind,
        "status": vr.status,
        "codes": sorted(f.code for f in vr.findings),
        "summary": chosen.summary.model_dump(mode="json") if chosen.summary is not None else None,
    }
    return sha256_of(data)
