"""Аналитика полётов (ARCHITECTURE §16). Чистые функции над ``FlightRecord``, без ввода-вывода.

Правила:

- **период** — ``(to − days, to]`` по дате отправления; ``to`` — часы сценария. Рейсы позже часов в период не входят;
- **рейс и заказ считаются отдельно**: рейс — запись истории; заказ — заявка (``request_ref``). Рейс с деталью туда и
  пробами обратно — один рейс и два заказа;
- **итог рейса** (``flight_outcome``): не завершён — «В пути»; завершён досрочно или без передачи всего груза рейса —
  «Неуспешный»; весь груз передан, но хотя бы одно место позже срока заявки — «С опозданием»; иначе — «Успешный».
  Потеря связи — событие, на итог сама не влияет;
- **заказ доставлен**, когда переданы все его места (по всем рейсам истории); момент доставки — передача последнего
  места. Заказ относится к периоду, если рейс, передавший последнее место, отправлен в периоде. Так заказ из
  нескольких рейсов считается один раз;
- **доли** — только при ненулевом знаменателе, иначе ``None`` («Нет данных»).
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from app.domain import costs
from app.domain.models import (
    AnalyticsCargoCategory,
    AnalyticsSummary,
    CargoCategoryCount,
    CargoKind,
    CargoOutcome,
    EmergencyEffect,
    FlightCargo,
    FlightCargoRecord,
    FlightDetail,
    FlightEffect,
    FlightOutcome,
    FlightRecord,
    FlightRow,
    FlightSource,
    OutcomeCount,
    RequestPriority,
)

CATEGORY_ORDER: tuple[AnalyticsCargoCategory, ...] = (
    "emergency_part", "planned_part", "consumable", "sample", "other",
)
CATEGORY_LABELS: dict[AnalyticsCargoCategory, str] = {
    "emergency_part": "Аварийные детали",
    "planned_part": "Плановые запчасти",
    "consumable": "Расходники",
    "sample": "Пробы для лаборатории",
    "other": "Другие грузы",
}
OUTCOME_LABELS: dict[FlightOutcome, str] = {
    "success": "Успешный",
    "late": "С опозданием",
    "failed": "Неуспешный",
    "in_flight": "В пути",
}
SOURCE_LABELS: dict[FlightSource, str] = {
    "plan_simulation": "Симуляция плана рейса",
    "synthetic_archive": "Демо-архив · синтетическая симуляция",
}
EFFECT_NOTE = (
    "Модельная оценка, не измерение. Дрон — фактическое ожидание детали в симуляции (старт рейса → передача) и модельная "
    "стоимость перевозки; автомобиль — модельная доставка из того же расчёта, с теми же заявкой и условиями. Простой — "
    "по правилу модели: минуты ожидания, округлённые вверх, × ставка заявки. Готовность ремонтной бригады в проекте не "
    "задаётся, поэтому ожидание начала ремонта считается до передачи детали."
)


def category_of(kind: CargoKind, priority: RequestPriority) -> AnalyticsCargoCategory:
    """Категория диаграммы из вида груза заявки и её приоритета: деталь аварийной заявки — аварийная, иначе плановая."""
    if kind == "part":
        return "emergency_part" if priority == "emergency" else "planned_part"
    if kind == "consumable":
        return "consumable"
    if kind == "sample":
        return "sample"
    return "other"


def is_finished(record: FlightRecord) -> bool:
    return record.ended_at is not None


def _late_s(c: FlightCargoRecord) -> float | None:
    if c.delivered_at is None:
        return None
    return max(0.0, (c.delivered_at - c.deadline_at).total_seconds())


def cargo_outcome(c: FlightCargoRecord, finished: bool) -> CargoOutcome:
    if c.units_delivered >= c.units_planned:
        late = _late_s(c)
        return "delivered_late" if late is not None and late > 0 else "delivered_on_time"
    if not finished:
        return "in_transit"
    return "partial" if c.units_delivered > 0 else "not_delivered"


def _minutes(seconds: float) -> int:
    return max(1, round(seconds / 60))


def flight_outcome(record: FlightRecord) -> tuple[FlightOutcome, str]:
    """Итог рейса и пояснение (правила — в описании модуля)."""
    finished = is_finished(record)
    if not finished:
        reason = "Рейс не завершён"
        if record.simulation_status == "stopped":
            reason += "; симуляция остановлена при перезапуске сервера"
        elif record.simulation_status == "paused":
            reason += "; симуляция на паузе"
        if record.link.state == "lost":
            reason += "; связь потеряна"
        return "in_flight", reason
    missing = [c for c in record.cargo if c.units_delivered < c.units_planned]
    if record.ended_early:
        return "failed", record.end_note or "Рейс завершён досрочно"
    if missing:
        names = ", ".join(f"{c.request_ref} «{c.name}»" for c in missing)
        note = f"; {record.end_note}" if record.end_note else ""
        return "failed", f"Не передан груз: {names}{note}"
    late = [(c, s) for c in record.cargo if (s := _late_s(c)) is not None and s > 0]
    if late:
        text = ", ".join(f"{c.request_ref} — на {_minutes(s)} мин" for c, s in late)
        return "late", f"Весь груз передан, срок нарушен: {text}"
    return "success", "Весь груз передан в срок, дрон вернулся на базу"


def to_cargo(c: FlightCargoRecord, finished: bool) -> FlightCargo:
    return FlightCargo(
        **c.model_dump(),
        category=category_of(c.kind, c.priority),
        outcome=cargo_outcome(c, finished),
        late_s=_late_s(c),
    )


def to_row(record: FlightRecord, point_names: Mapping[str, str], vehicle_names: Mapping[str, str]) -> FlightRow:
    outcome, reason = flight_outcome(record)
    finished = is_finished(record)
    cargo = [to_cargo(c, finished) for c in record.cargo]
    forward = [c for c in cargo if c.direction == "forward"]
    delivered = [c.delivered_at for c in forward]
    return FlightRow(
        id=record.id,
        code=record.code,
        source=record.source,
        source_label=SOURCE_LABELS[record.source],
        plan_id=record.plan_id,
        vehicle_id=record.vehicle_id,
        vehicle_name=vehicle_names.get(record.vehicle_id, record.vehicle_id),
        departure_at=record.departure_at,
        origin_id=record.origin_id,
        origin_name=point_names.get(record.origin_id, record.origin_id),
        destination_id=record.destination_id,
        destination_name=point_names.get(record.destination_id, record.destination_id),
        forward=forward,
        return_cargo=[c for c in cargo if c.direction == "return"],
        outcome=outcome,
        outcome_reason=reason,
        delivered_at=max(delivered) if delivered and all(d is not None for d in delivered) else None,  # type: ignore[type-var]
        ended_at=record.ended_at,
        link=record.link,
    )


def to_detail(
    record: FlightRecord,
    point_names: Mapping[str, str],
    vehicle_names: Mapping[str, str],
    effects: Sequence[FlightEffect],
) -> FlightDetail:
    row = to_row(record, point_names, vehicle_names)
    return FlightDetail(
        **row.model_dump(),
        planned_end_at=record.planned_end_at,
        ended_early=record.ended_early,
        end_note=record.end_note,
        simulation_status=record.simulation_status,
        events=record.events,
        route_geometry=record.route_geometry,
        effects=list(effects),
    )


# ---------------------------------------------------------------------------
# Период
# ---------------------------------------------------------------------------


def period_bounds(clock: datetime, days: int) -> tuple[datetime, datetime]:
    """Последние ``days`` суток до часов сценария."""
    return clock - timedelta(days=days), clock


def date_bounds(clock: datetime, from_date: date, to_date: date) -> tuple[datetime, datetime]:
    """Календарные даты по местному времени часов сценария: с 00:00:00 первой до 23:59:59 последней,
    конец — не позже часов сценария."""
    tz = clock.tzinfo
    from_at = datetime.combine(from_date, time(0, 0), tzinfo=tz)
    to_at = datetime.combine(to_date, time(23, 59, 59), tzinfo=tz)
    return from_at, min(to_at, clock)


def in_period(record: FlightRecord, from_at: datetime, to_at: datetime) -> bool:
    """Период — по моменту отправления, обе границы включены."""
    return from_at <= record.departure_at <= to_at


def newest_first(records: Iterable[FlightRecord]) -> list[FlightRecord]:
    return sorted(records, key=lambda r: (r.departure_at, r.id), reverse=True)


# ---------------------------------------------------------------------------
# Заказы
# ---------------------------------------------------------------------------


@dataclass
class OrderState:
    """Заказ (заявка) по всей истории: сколько мест передано, когда и каким рейсом — последнее."""

    ref: str
    category: AnalyticsCargoCategory
    priority: RequestPriority
    units: int
    deadline_at: datetime
    flight_ids: list[str] = field(default_factory=list)
    delivered_units: int = 0
    delivered_at: datetime | None = None
    completing_flight_id: str | None = None

    @property
    def delivered(self) -> bool:
        return self.completing_flight_id is not None

    @property
    def on_time(self) -> bool:
        return self.delivered_at is not None and self.delivered_at <= self.deadline_at


def orders_from(records: Iterable[FlightRecord]) -> dict[str, OrderState]:
    """Состояние заказов по истории рейсов. Части считаются по порядку передачи; заказ доставлен, когда переданы
    все его места, — повторные передачи сверх заказа его не «доставляют» второй раз."""
    orders: dict[str, OrderState] = {}
    parts: list[tuple[datetime, str, FlightCargoRecord]] = []
    for r in records:
        for c in r.cargo:
            order = orders.get(c.request_ref)
            if order is None:
                order = orders[c.request_ref] = OrderState(
                    ref=c.request_ref, category=category_of(c.kind, c.priority), priority=c.priority,
                    units=c.order_units, deadline_at=c.deadline_at,
                )
            if r.id not in order.flight_ids:
                order.flight_ids.append(r.id)
            if c.units_delivered > 0 and c.delivered_at is not None:
                parts.append((c.delivered_at, r.id, c))
    for delivered_at, flight_id, c in sorted(parts, key=lambda p: (p[0], p[1])):
        order = orders[c.request_ref]
        if order.delivered:
            continue
        order.delivered_units += c.units_delivered
        if order.delivered_units >= order.units:
            order.delivered_at = delivered_at
            order.completing_flight_id = flight_id
    return orders


def delivered_in(orders: Mapping[str, OrderState], flight_ids: set[str]) -> list[OrderState]:
    """Заказы, последнее место которых передал рейс периода."""
    return [o for o in orders.values() if o.completing_flight_id in flight_ids]


# ---------------------------------------------------------------------------
# Показатели
# ---------------------------------------------------------------------------


def share(numerator: int, denominator: int) -> float | None:
    return None if denominator == 0 else numerator / denominator


def summary(period: Sequence[FlightRecord], orders: Mapping[str, OrderState]) -> AnalyticsSummary:
    outcomes = [flight_outcome(r)[0] for r in period]
    finished = [r for r, o in zip(period, outcomes, strict=True) if o != "in_flight"]
    success = outcomes.count("success")
    late = outcomes.count("late")
    failed = outcomes.count("failed")
    delivered_flights = success + late
    ids = {r.id for r in period}
    delivered = delivered_in(orders, ids)
    on_time = sum(1 for o in delivered if o.on_time)
    with_cargo = sum(
        1 for r in finished if any(c.direction == "return" and c.units_delivered > 0 for c in r.cargo)
    )
    weight = sum(
        c.order_weight_kg * c.units_delivered / c.order_units for r in period for c in r.cargo if c.units_delivered > 0
    )
    return AnalyticsSummary(
        flights_sent=len(period),
        flights_finished=len(finished),
        flights_in_flight=outcomes.count("in_flight"),
        flights_success=success,
        flights_late=late,
        flights_failed=failed,
        flights_delivered=delivered_flights,
        flights_delivered_share=share(delivered_flights, len(finished)),
        orders_delivered=len(delivered),
        orders_on_time=on_time,
        orders_on_time_share=share(on_time, len(delivered)),
        returns_finished=len(finished),
        returns_with_cargo=with_cargo,
        returns_with_cargo_share=share(with_cargo, len(finished)),
        delivered_weight_kg=round(weight, 6),
    )


def outcome_chart(period: Sequence[FlightRecord]) -> list[OutcomeCount]:
    """Рейсы периода по итогам; доля — от отправленных рейсов, «В пути» тоже часть целого."""
    outcomes = [flight_outcome(r)[0] for r in period]
    return [
        OutcomeCount(
            outcome=o, label=OUTCOME_LABELS[o], flights_count=outcomes.count(o), share=share(outcomes.count(o), len(outcomes))
        )
        for o in OUTCOME_LABELS
    ]


def cargo_chart(orders: Mapping[str, OrderState], flight_ids: set[str]) -> list[CargoCategoryCount]:
    """Доставленные заказы периода по категориям — заказы, а не рейсы; все категории, в том числе нулевые."""
    delivered = delivered_in(orders, flight_ids)
    return [
        CargoCategoryCount(
            category=cat, label=CATEGORY_LABELS[cat], orders_count=sum(1 for o in delivered if o.category == cat),
        )
        for cat in CATEGORY_ORDER
    ]


# ---------------------------------------------------------------------------
# Экономический эффект
# ---------------------------------------------------------------------------


def flight_effect(record: FlightRecord, cargo: FlightCargoRecord, single_flight: bool = True) -> FlightEffect:
    """Модельный эффект аварийной доставки одного заказа рейсом по сравнению с автомобилем."""
    missing: list[str] = []
    cmp = record.car_comparison
    drone_wait: float | None = None
    if cargo.delivered_at is not None and cargo.units_delivered >= cargo.units_planned:
        drone_wait = max(0.0, (cargo.delivered_at - record.departure_at).total_seconds())
    else:
        missing.append("фактическое время передачи детали")
    if not single_flight:
        missing.append("сравнение одной заявки: заказ перевозился несколькими рейсами")
    car_wait: float | None = None
    car_total: float | None = None
    drone_total: float | None = None
    if cmp is None:
        missing.append("снимок модельного расчёта автомобиля")
    else:
        if cmp.car_status != "pass":
            why = "; ".join(cmp.car_reasons) or "недостаточно данных"
            missing.append(f"автомобиль не проходит проверку модели: {why}")
        else:
            car_wait = cmp.car_delivery_s
            car_total = cmp.car_total_with_downtime_rub
            if car_wait is None:
                missing.append("время доставки автомобилем")
            if cmp.car_cost_rub is None:
                missing.append("тариф автомобиля")
        if cmp.downtime_applies and cmp.downtime_rate_rub_per_min is None:
            missing.append("ставка простоя заявки")
        if cmp.drone_cost_rub is None:
            missing.append("тариф дрона")
        if drone_wait is not None and cmp.drone_cost_rub is not None:
            loss = costs.downtime(cmp.downtime_applies, cmp.downtime_rate_rub_per_min, drone_wait).loss_rub
            drone_total = costs.total_with_downtime_rub(cmp.drone_cost_rub, loss)
    saved = None if car_wait is None or drone_wait is None or not single_flight else car_wait - drone_wait
    saving = None if car_total is None or drone_total is None or not single_flight else car_total - drone_total
    return FlightEffect(
        request_ref=cargo.request_ref,
        included=saved is not None,
        missing=missing,
        drone_wait_s=drone_wait,
        car_wait_s=car_wait,
        waiting_saved_s=saved,
        drone_total_rub=drone_total,
        car_total_rub=car_total,
        total_saving_rub=saving,
    )


def record_effects(record: FlightRecord, orders: Mapping[str, OrderState] | None = None) -> list[FlightEffect]:
    """Эффект по аварийным заказам рейса, доставленным полностью этим рейсом."""
    out = []
    for c in record.cargo:
        if c.direction != "forward" or c.priority != "emergency" or c.units_delivered < c.units_planned:
            continue
        single = True if orders is None else len(orders[c.request_ref].flight_ids) == 1
        out.append(flight_effect(record, c, single))
    return out


def emergency_effect(period: Sequence[FlightRecord], orders: Mapping[str, OrderState]) -> EmergencyEffect:
    """Эффект аварийных заказов, доставленных дроном за период."""
    ids = {r.id for r in period}
    by_id = {r.id: r for r in period}
    items: list[FlightEffect] = []
    for order in delivered_in(orders, ids):
        if order.priority != "emergency":
            continue
        record = by_id[order.completing_flight_id]  # type: ignore[index]
        cargo = next(c for c in record.cargo if c.request_ref == order.ref)
        items.append(flight_effect(record, cargo, single_flight=len(order.flight_ids) == 1))
    included = [i for i in items if i.included]
    missing: list[str] = []
    if not items:
        missing.append("аварийные заказы, доставленные дроном за период")
    for i in items:
        for m in i.missing:
            text = f"{i.request_ref}: {m}"
            if text not in missing:
                missing.append(text)
    waiting = sum(i.waiting_saved_s for i in included if i.waiting_saved_s is not None) if included else None
    rub_known = bool(included) and all(i.total_saving_rub is not None for i in included)
    total = sum(i.total_saving_rub for i in included if i.total_saving_rub is not None) if rub_known else None
    return EmergencyEffect(
        candidates_count=len(items),
        orders_count=len(included),
        waiting_saved_s=waiting,
        total_saving_rub=total,
        items=items,
        missing=missing,
        note=EFFECT_NOTE,
    )
