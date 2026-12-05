"""Планы рейсов: кандидаты на обратный груз, предпросмотр, подтверждение, чтение, отмена (ARCHITECTURE §15.4–15.6).

- Расчёт — ``domain/planning.py`` + ``resolve.build_resolved`` + ``engine.calculate``: одна функция
  ``build_preview`` для предпросмотра и для пересчёта при подтверждении (D18), поэтому числа не расходятся.
- Предпросмотр и подбор кандидатов только читают БД.
- Подтверждение — одна транзакция ``BEGIN IMMEDIATE`` (``plans_repo.immediate``). Маршруты получаются до неё:
  дорожный маршрут может потребовать записи в кэш через отдельное соединение, а транзакция уже держит
  блокировку записи. Порядок шагов:

  1. ключ подтверждения уже есть: тот же хэш тела → тот же план (200); другой → ``idempotency_conflict``;
  2. заявки: 404 → недоступна (``request_unavailable``, путь ``forward`` / ``return_choice``) →
     устаревшая версия (``version_conflict``) — тот же порядок, что у изменения заявки (§15.3);
  3. пересчёт предпросмотра; отпечаток не совпал → ``stale_preview``;
  4. подтверждение закрыто → ``plan_not_confirmable``; есть опоздание без согласия → ``lateness_not_accepted``;
  5. ручной обратный груз → новая заявка Б → А со ссылкой на прямую (сразу «Назначена»);
  6. условное резервирование ``open → assigned`` по версии; не вышло → ``request_unavailable``;
  7. план со снимком предпросмотра и связи; уникальный индекс активных связей — последняя защита (D20).

  Любая ошибка откатывает всю транзакцию, в том числе созданную ручную заявку.
- Отмена — только из ``confirmed``: заявки → «Открыта» (версия растёт), связи неактивны, план ``cancelled``;
  созданная, но не запущенная симуляция плана удаляется вместе с журналом.

Симуляция плана и переходы состояний по её событиям (§15.7) — ``services/plan_simulation.py``.
"""

from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
import sqlite3

import httpx
from pydantic import ValidationError

from app.api.errors import conflict, conflict_at, not_found, validation_error
from app.config import Settings
from app.data.reference import point_by_id
from app.domain import engine, planning, queue
from app.domain.models import (
    AirRoute,
    CalculationResult,
    ErrorField,
    Finding,
    LegCargo,
    Mode,
    PlanConfirm,
    PlanDetail,
    PlanPreview,
    PlanSelection,
    PlanStatus,
    PlanSummary,
    PlanVariant,
    PlanVariants,
    Point,
    Provenance,
    Reference,
    Request,
    RequestCreate,
    ResolvedParams,
    ReturnCandidate,
    ReturnCandidates,
    ReturnCandidatesRequest,
    RoadRoute,
    ScenarioParams,
    SimulationSummary,
    VehicleOverrides,
    WeatherPresetId,
    chosen_drone_route,
)
from app.services import clock as clock_service
from app.services import resolve
from app.storage import plans_repo, requests_repo
from app.storage import simulations_repo as sim_repo
from app.storage.db import connection

STALE_PREVIEW_MESSAGE = "Данные изменились, пересчитайте план"

_STATE_NAMES = {
    "assigned": "назначена",
    "in_transit": "в пути",
    "delivered": "доставлена",
    "cancelled": "отменена",
    "open": "открыта",
}


# ---------------------------------------------------------------------------
# Заявки плана: загрузка и проверки
# ---------------------------------------------------------------------------


def _require_request(conn: sqlite3.Connection, request_id: int) -> Request:
    request = requests_repo.get(conn, request_id)
    if request is None:
        raise not_found(f"Заявка № {request_id} не найдена")
    return request


def _unavailable_text(request: Request, role: str) -> str:
    """Почему заявку нельзя взять в план. ``role`` — ``forward`` или ``return_choice``."""
    if request.state == "assigned":
        plan = f" (план № {request.plan_id})" if request.plan_id is not None else ""
        text = f"Заявка № {request.id} уже назначена другому плану{plan}"
    else:
        text = f"Заявка № {request.id} {_STATE_NAMES.get(request.state, request.state)} — запланировать её нельзя"
    hint = "Обновите список кандидатов" if role == "return_choice" else "Обновите очередь заявок"
    return f"{text}. {hint}"


def _check_available(request: Request, expected_version: int, role: str) -> None:
    """Порядок §15.3: недоступна (не открыта) → устаревшая версия."""
    if request.state != "open":
        raise conflict_at("request_unavailable", role, _unavailable_text(request, role))
    if request.version != expected_version:
        raise conflict_at(
            "version_conflict",
            f"{role}.version",
            f"Заявка № {request.id} изменена: актуальная версия {request.version}, в запросе {expected_version}. "
            "Обновите данные и пересчитайте план",
        )


def _point_name(reference: Reference, point_id: str) -> str:
    point = point_by_id(reference, point_id)
    return point.name if point is not None else point_id


def _check_direction(reference: Reference, forward: Request, candidate: Request) -> None:
    """Обратный груз — заявка Б → А той же пары точек (по id), не сама прямая заявка."""
    if candidate.id == forward.id:
        raise validation_error([ErrorField(path="return_choice.id", message="Прямая заявка не может быть обратным грузом")])
    if (candidate.origin_id, candidate.destination_id) != (forward.destination_id, forward.origin_id):
        need = f"{_point_name(reference, forward.destination_id)} → {_point_name(reference, forward.origin_id)}"
        have = f"{_point_name(reference, candidate.origin_id)} → {_point_name(reference, candidate.destination_id)}"
        raise validation_error([ErrorField(
            path="return_choice.id",
            message=f"Заявка № {candidate.id} ({have}) не встречная для заявки № {forward.id}: нужна заявка {need}",
        )])


@dataclass(frozen=True)
class _Loaded:
    now: datetime
    forward: Request
    return_request: Request | None
    pool: list[Request]


def _load(
    conn: sqlite3.Connection, reference: Reference, selection: PlanSelection, clock_override: datetime | None
) -> _Loaded:
    """Часы, заявки выбора с проверками и все заявки (для кандидатов) — в одном чтении."""
    now = clock_service.read_clock(conn, clock_override)
    forward = _require_request(conn, selection.forward.id)
    return_request: Request | None = None
    choice = selection.return_choice
    if choice.kind == "request":
        return_request = _require_request(conn, choice.id)
        _check_direction(reference, forward, return_request)
    _check_available(forward, selection.forward.version, "forward")
    if choice.kind == "request":
        assert return_request is not None
        _check_available(return_request, choice.version, "return_choice")
    return _Loaded(now=now, forward=forward, return_request=return_request, pool=requests_repo.list_all(conn))


# ---------------------------------------------------------------------------
# Расчёт: вход ядра, варианты, кандидаты, предпросмотр
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _PlanContext:
    """Всё, что одинаково для обоих вариантов и всех кандидатов: прямая заявка, старт, транспорт, условия."""

    reference: Reference
    forward: Request
    origin: Point
    destination: Point
    scenario: ScenarioParams
    mode: Mode
    start_at: datetime
    air: AirRoute
    road: RoadRoute
    prefix: str

    def maker(self, return_provenance: Provenance | None) -> planning.MakeResolved:
        forward_leg = planning.leg_from_request(self.forward, self.start_at)
        f = self.forward

        def make(return_cargo: LegCargo | None) -> ResolvedParams:
            return resolve.build_resolved(
                self.reference,
                origin=self.origin,
                destination=self.destination,
                scenario=self.scenario,
                forward=forward_leg,
                return_cargo=return_cargo,
                downtime_applies=f.causes_downtime,
                downtime_rate_rub_per_min=f.downtime_rate_rub_per_min,
                air_route=self.air,
                road_route=self.road,
                forward_provenance=f.provenance,
                return_provenance=return_provenance if return_cargo is not None else None,
                downtime_provenance=f.provenance if f.downtime_rate_rub_per_min is not None else None,
                prefix=self.prefix,
            )

        return make

    def candidates(
        self, pool: Sequence[Request], now: datetime, empty: CalculationResult, blockers: Sequence[Finding]
    ) -> list[ReturnCandidate]:
        """Встречные открытые заявки с вердиктом; при ограничении плана (D21) — пусто."""
        if blockers:
            return []
        items = []
        for request in pool:
            if not planning.is_return_candidate(self.forward, request):
                continue
            leg = planning.leg_from_request(request, self.start_at)
            with_return = planning.calculate_variant(self.maker(request.provenance), leg, empty.calculated_at)
            items.append(planning.make_candidate(queue.to_row(request, now), empty, with_return, self.mode, self.start_at))
        return planning.order_candidates(items)


def _context(
    reference: Reference,
    forward: Request,
    *,
    scenario: ScenarioParams,
    mode: Mode,
    start_at: datetime,
    air: AirRoute,
    road: RoadRoute,
    prefix: str,
) -> _PlanContext:
    origin, destination = resolve.resolve_points(reference, forward.origin_id, forward.destination_id)
    return _PlanContext(
        reference=reference, forward=forward, origin=origin, destination=destination, scenario=scenario, mode=mode,
        start_at=start_at, air=air, road=road, prefix=prefix,
    )


def build_preview(
    reference: Reference,
    selection: PlanSelection,
    *,
    loaded: _Loaded,
    air: AirRoute,
    road: RoadRoute,
    calculated_at: datetime | None = None,
) -> PlanPreview:
    """Предпросмотр по уже проверенным заявкам и маршрутам; без ввода-вывода. Одна функция для
    ``POST /plans/preview`` и для пересчёта при подтверждении."""
    start_at = selection.start_at or loaded.now
    filled = selection.model_copy(update={"start_at": start_at})
    ctx = _context(
        reference, loaded.forward, scenario=selection.scenario, mode=selection.mode, start_at=start_at, air=air,
        road=road, prefix="scenario",
    )
    choice = selection.return_choice
    return_leg: LegCargo | None = None
    return_provenance: Provenance | None = None
    if choice.kind == "request":
        assert loaded.return_request is not None
        return_leg = planning.leg_from_request(loaded.return_request, start_at)
        return_provenance = loaded.return_request.provenance
    elif choice.kind == "manual":
        return_leg = planning.leg_from_manual(choice.request, start_at)
        return_provenance = resolve.USER_INPUT

    empty_result, with_result = planning.compute_variants(ctx.maker(return_provenance), return_leg, calculated_at)
    empty = planning.make_variant("empty", empty_result, selection.mode, start_at)
    with_return = (
        planning.make_variant("with_return", with_result, selection.mode, start_at) if with_result is not None else None
    )
    chosen = with_return or empty
    blockers = planning.plan_blockers(ctx.origin)
    vehicle_id = planning.vehicle_result(empty_result, selection.mode).vehicle_id
    return PlanPreview(
        selection=filled,
        vehicle_id=vehicle_id,
        forward=loaded.forward,
        return_request=loaded.return_request,
        variants=PlanVariants(empty=empty, with_return=with_return),
        comparison=planning.compare(empty, with_return, selection.mode) if with_return is not None else None,
        candidates=ctx.candidates(loaded.pool, loaded.now, empty_result, blockers),
        confirm=planning.confirmability(
            chosen,
            selection.mode,
            blockers,
            forward_request_id=loaded.forward.id,
            return_request_id=loaded.return_request.id if loaded.return_request is not None else None,
        ),
        fingerprint=planning.fingerprint(
            formula_version=engine.FORMULA_VERSION,
            selection=filled,
            vehicle_id=vehicle_id,
            resolved=empty_result.resolved,
            chosen=chosen,
            mode=selection.mode,
        ),
        formula_version=engine.FORMULA_VERSION,
    )


def _routes(
    settings: Settings, reference: Reference, request: Request, transport: httpx.BaseTransport | None
) -> tuple[Point, Point, AirRoute, RoadRoute]:
    origin, destination = resolve.resolve_points(reference, request.origin_id, request.destination_id)
    air, road = resolve.routes_for(settings, reference, origin, destination, transport)
    return origin, destination, air, road


# ---------------------------------------------------------------------------
# Кандидаты на обратный груз (§15.5)
# ---------------------------------------------------------------------------


def _candidates_response(
    settings: Settings,
    reference: Reference,
    request_id: int,
    *,
    mode: Mode,
    start_at: datetime | None,
    scenario_for: Callable[[Point, Point, AirRoute], ScenarioParams],
    prefix: str,
    transport: httpx.BaseTransport | None,
) -> ReturnCandidates:
    with connection(settings.db_path) as conn:
        now = clock_service.read_clock(conn, settings.scenario_clock)
        forward = _require_request(conn, request_id)
        pool = requests_repo.list_all(conn)
    if forward.state != "open":
        raise conflict(_unavailable_text(forward, "forward"), "request_unavailable")
    origin, destination, air, road = _routes(settings, reference, forward, transport)
    start = start_at or now
    ctx = _context(
        reference, forward, scenario=scenario_for(origin, destination, air), mode=mode, start_at=start, air=air,
        road=road, prefix=prefix,
    )
    empty, _ = planning.compute_variants(ctx.maker(None), None)
    blockers = planning.plan_blockers(origin)
    return ReturnCandidates(
        forward=queue.to_row(forward, now),
        mode=mode,
        vehicle_id=planning.vehicle_result(empty, mode).vehicle_id,
        start_at=start,
        plan_blockers=blockers,
        items=ctx.candidates(pool, now, empty, blockers),
    )


def return_candidates(
    settings: Settings,
    reference: Reference,
    request_id: int,
    body: ReturnCandidatesRequest,
    transport: httpx.BaseTransport | None = None,
) -> ReturnCandidates:
    """``POST /requests/{id}/return-candidates``: условия — из тела."""
    return _candidates_response(
        settings, reference, request_id, mode=body.mode, start_at=body.start_at,
        scenario_for=lambda *_: body.scenario, prefix="scenario", transport=transport,
    )


def default_scenario(
    reference: Reference,
    origin: Point,
    destination: Point,
    air: AirRoute,
    *,
    drone_id: str | None = None,
    weather_preset: WeatherPresetId | None = None,
) -> ScenarioParams:
    """Условия по умолчанию: дрон плана и погода из справочника, инфраструктура — из точек (§5.5).

    Маршрут дрона — в обход зон без связи, если прямой их пересекает и обход построен; связь — по нему."""
    preset_id = weather_preset or reference.defaults.weather_preset
    weather = next(p.weather for p in reference.weather_presets if p.id == preset_id)
    drone_route = "detour" if air.detour is not None else "direct"
    return ScenarioParams(
        drone_id=drone_id or reference.defaults.plan_drone_id,
        weather=weather,
        infrastructure=resolve.default_infrastructure(origin, destination, resolve.drone_route_of(air, drone_route)),
        vehicle_overrides=VehicleOverrides(drone=None, car=None, helicopter=None),
        drone_route=drone_route,
    )


def return_candidates_default(
    settings: Settings,
    reference: Reference,
    request_id: int,
    *,
    mode: Mode,
    drone_id: str | None,
    start_at: datetime | None,
    weather_preset: WeatherPresetId | None,
    transport: httpx.BaseTransport | None = None,
) -> ReturnCandidates:
    """``GET /requests/{id}/return-candidates``: условия по умолчанию из справочника."""
    return _candidates_response(
        settings, reference, request_id, mode=mode, start_at=start_at,
        scenario_for=lambda o, d, a: default_scenario(reference, o, d, a, drone_id=drone_id, weather_preset=weather_preset),
        prefix="", transport=transport,
    )


# ---------------------------------------------------------------------------
# Предпросмотр (§15.6)
# ---------------------------------------------------------------------------


def preview_plan(
    settings: Settings, reference: Reference, selection: PlanSelection, transport: httpx.BaseTransport | None = None
) -> PlanPreview:
    """Два варианта, разница, кандидаты, условия подтверждения. Ничего не пишет в БД."""
    with connection(settings.db_path) as conn:
        loaded = _load(conn, reference, selection, settings.scenario_clock)
    _, _, air, road = _routes(settings, reference, loaded.forward, transport)
    return build_preview(reference, selection, loaded=loaded, air=air, road=road)


# ---------------------------------------------------------------------------
# Чтение планов
# ---------------------------------------------------------------------------


def chosen_variant(preview: PlanPreview, chosen: str) -> PlanVariant:
    """Выбранный вариант снимка: ``with_return`` или ``empty``. Расписание — ``variant.result.vehicles.<mode>.cycles``,
    линия — ``variant.result.resolved.air_route.geometry`` (дрон, вертолёт) или ``road_route.geometry`` (автомобиль)."""
    if chosen == "with_return" and preview.variants.with_return is not None:
        return preview.variants.with_return
    return preview.variants.empty


def _simulation(conn: sqlite3.Connection, plan_id: int) -> SimulationSummary | None:
    brief = plans_repo.simulation_brief(conn, plan_id)
    if brief is None or brief.updated_at is None:
        return None
    try:
        return SimulationSummary(
            id=brief.id, scenario_id=None, plan_id=plan_id,
            status=brief.status,  # type: ignore[arg-type]
            updated_at=brief.updated_at,
        )
    except ValidationError:
        return None


def _detail(conn: sqlite3.Connection, row: plans_repo.PlanRow) -> PlanDetail:
    preview = PlanPreview.model_validate_json(row.snapshot_json)
    ids = plans_repo.links(conn, row.id)
    forward = requests_repo.get(conn, ids["forward"])
    assert forward is not None
    return_request = requests_repo.get(conn, ids["return"]) if "return" in ids else None
    summary = chosen_variant(preview, row.chosen).summary
    return PlanDetail(
        id=row.id,
        status=row.status,
        mode=row.mode,
        vehicle_id=row.vehicle_id,
        start_at=row.start_at,
        chosen=row.chosen,
        forward=forward,
        return_request=return_request,
        cost_total_rub=summary.cost_total_rub if summary is not None else None,
        vehicle_free_at=summary.vehicle_free_at if summary is not None else None,
        drone_route=chosen_drone_route(chosen_variant(preview, row.chosen).result) if row.mode == "drone" else None,
        simulation=_simulation(conn, row.id),
        created_at=row.created_at,
        updated_at=row.updated_at,
        preview=preview,
        lateness_accepted=row.lateness_accepted,
        cancelled_at=row.cancelled_at,
    )


def _summary(detail: PlanDetail) -> PlanSummary:
    return PlanSummary.model_validate({name: getattr(detail, name) for name in PlanSummary.model_fields})


def load_detail(conn: sqlite3.Connection, plan_id: int) -> PlanDetail:
    """План со снимком в открытом соединении; нет плана — 404."""
    row = plans_repo.get(conn, plan_id)
    if row is None:
        raise not_found(f"План № {plan_id} не найден")
    return _detail(conn, row)


def get_plan(settings: Settings, plan_id: int) -> PlanDetail:
    with connection(settings.db_path) as conn:
        return load_detail(conn, plan_id)


def list_plans(settings: Settings, statuses: Collection[PlanStatus] | None = None) -> list[PlanSummary]:
    """Планы, новые первыми; ``statuses`` пусто — все."""
    with connection(settings.db_path) as conn:
        return [_summary(_detail(conn, row)) for row in plans_repo.list_plans(conn, statuses)]


# ---------------------------------------------------------------------------
# Подтверждение (§15.6)
# ---------------------------------------------------------------------------


def _selection(body: PlanConfirm) -> PlanSelection:
    return PlanSelection(
        forward=body.forward, return_choice=body.return_choice, mode=body.mode, start_at=body.start_at,
        scenario=body.scenario,
    )


def request_hash(body: PlanConfirm) -> str:
    """Хэш тела подтверждения без ключа: тот же ключ с другим содержимым — конфликт."""
    return planning.sha256_of(body.model_dump(mode="json", exclude={"idempotency_key"}))


def _reserve(conn: sqlite3.Connection, request: Request, role: str, wall: datetime) -> None:
    """Условно перевести открытую заявку нужной версии в «Назначена»; гонка проиграна — 409, откат всего."""
    ok = requests_repo.set_state(
        conn, request.id, from_state="open", to_state="assigned", updated_at=wall, expected_version=request.version
    )
    if not ok:
        current = requests_repo.get(conn, request.id) or request
        raise conflict_at("request_unavailable", role, _unavailable_text(current, role))


def confirm_plan(
    settings: Settings, reference: Reference, body: PlanConfirm, transport: httpx.BaseTransport | None = None
) -> tuple[PlanDetail, bool]:
    """Подтвердить план. Возвращает план и признак «создан сейчас» (``False`` — повтор с тем же ключом, 200)."""
    selection = _selection(body)
    body_hash = request_hash(body)

    # Маршруты — до транзакции записи (см. модуль).
    with connection(settings.db_path) as conn:
        already = plans_repo.find_by_key(conn, body.idempotency_key)
        prefetched = requests_repo.get(conn, body.forward.id)
    routes = None
    if already is None and prefetched is not None:
        routes = _routes(settings, reference, prefetched, transport)

    with plans_repo.immediate(settings.db_path) as conn:
        existing = plans_repo.find_by_key(conn, body.idempotency_key)
        if existing is not None:
            if existing.request_hash == body_hash:
                return _detail(conn, existing), False
            raise conflict_at(
                "idempotency_conflict",
                "idempotency_key",
                f"Ключ подтверждения уже использован для плана № {existing.id} с другими данными. "
                "Пересчитайте план и подтвердите его заново",
            )

        loaded = _load(conn, reference, selection, settings.scenario_clock)
        forward = loaded.forward
        if routes is None or (routes[0].id, routes[1].id) != (forward.origin_id, forward.destination_id):
            raise conflict_at("stale_preview", "fingerprint", STALE_PREVIEW_MESSAGE)
        preview = build_preview(reference, selection, loaded=loaded, air=routes[2], road=routes[3])
        if preview.fingerprint != body.fingerprint:
            raise conflict_at("stale_preview", "fingerprint", STALE_PREVIEW_MESSAGE)
        if not preview.confirm.allowed:
            raise conflict(planning.not_confirmable_message(preview.confirm.blockers), "plan_not_confirmable")
        late = preview.confirm.requires_lateness_acceptance
        if late and not body.accept_lateness:
            raise conflict_at("lateness_not_accepted", "accept_lateness", planning.lateness_message(preview.confirm.lateness))

        wall = clock_service.wall_now()
        choice = selection.return_choice
        return_id: int | None = None
        if choice.kind == "manual":
            fields = RequestCreate(
                origin_id=forward.destination_id,
                destination_id=forward.origin_id,
                **choice.request.model_dump(),
            )
            return_id = requests_repo.insert(
                conn, fields, created_at=loaded.now, updated_at=wall, provenance_kind="user_input",
                state="assigned", linked_forward_request_id=forward.id,
            )
        _reserve(conn, forward, "forward", wall)
        if choice.kind == "request":
            assert loaded.return_request is not None
            _reserve(conn, loaded.return_request, "return_choice", wall)
            return_id = loaded.return_request.id

        plan_id = plans_repo.insert_plan(
            conn,
            mode=selection.mode,
            vehicle_id=preview.vehicle_id,
            start_at=preview.selection.start_at or loaded.now,
            chosen="empty" if choice.kind == "empty" else "with_return",
            lateness_accepted=late and body.accept_lateness,
            idempotency_key=body.idempotency_key,
            request_hash=body_hash,
            fingerprint=preview.fingerprint,
            snapshot_json=preview.model_dump_json(),
            formula_version=preview.formula_version,
            created_at=wall,
        )
        try:
            plans_repo.insert_link(conn, plan_id, forward.id, "forward")
            if return_id is not None:
                plans_repo.insert_link(conn, plan_id, return_id, "return")
        except sqlite3.IntegrityError as exc:
            raise conflict(
                "Заявка уже закреплена за другим планом. Обновите список кандидатов", "request_unavailable"
            ) from exc
        return load_detail(conn, plan_id), True


# ---------------------------------------------------------------------------
# Отмена (§15.6)
# ---------------------------------------------------------------------------


def cancel_plan(settings: Settings, plan_id: int) -> PlanDetail:
    """Отменить план до начала исполнения: заявки → «Открыта», связи неактивны, план ``cancelled``."""
    with plans_repo.immediate(settings.db_path) as conn:
        row = plans_repo.get(conn, plan_id)
        if row is None:
            raise not_found(f"План № {plan_id} не найден")
        if row.status == "cancelled":
            raise conflict(f"План № {plan_id} уже отменён", "conflict")
        if row.status != "confirmed":
            done = "выполняется" if row.status == "in_progress" else "завершён"
            raise conflict(f"План № {plan_id} уже {done} — отменить его нельзя", "plan_already_started")
        # Симуляция создана, но не запущена — удаляется вместе с журналом (§15.7). Запущенная симуляция
        # переводит план в in_progress, поэтому сюда попасть не может; защита — на случай рассогласования.
        simulation = sim_repo.get_simulation_by_plan(conn, plan_id)
        if simulation is not None:
            if simulation.status != "created":
                raise conflict(f"Симуляция плана № {plan_id} уже запускалась — отменить план нельзя", "plan_already_started")
            sim_repo.delete_simulation(conn, simulation.id)
        wall = clock_service.wall_now()
        for request_id in plans_repo.links(conn, plan_id).values():
            if not requests_repo.set_state(conn, request_id, from_state="assigned", to_state="open", updated_at=wall):
                current = requests_repo.get(conn, request_id)
                state = _STATE_NAMES.get(current.state, current.state) if current is not None else "недоступна"
                raise conflict(
                    f"Заявка № {request_id} плана № {plan_id} уже {state} — отменить план нельзя", "plan_already_started"
                )
        plans_repo.deactivate_links(conn, plan_id)
        if not plans_repo.set_status(
            conn, plan_id, from_status="confirmed", to_status="cancelled", updated_at=wall, cancelled_at=wall
        ):
            raise conflict(f"План № {plan_id} изменился во время отмены. Обновите данные", "conflict")
        return load_detail(conn, plan_id)

