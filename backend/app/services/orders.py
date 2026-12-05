"""Расчёты (``Order``) и их сценарии (ARCHITECTURE §9, §12, D3, D4).

- Расчёт = название + статус (``draft`` | ``calculated``) + сценарии. Сценарий ``base`` создаётся вместе с расчётом,
  ``cautious`` — из рассчитанного ``base`` (копия входов + погода ``cautious``, ``domain.scenarios.make_cautious``);
  различия входов — ``domain.scenarios.diff_inputs``.
- Сценарий хранит текущие входы (черновик ``OrderDraft``), результат и входы, по которым получен результат
  (``result_inputs_json``): ``result_matches_inputs`` — совпадают ли они с текущими.
- Происхождение грузов при пересчёте наследуется от прошлого результата того же сценария (у осторожного при
  создании — от базового): неизменённое значение сохраняет метку (``synthetic`` у демо), изменённое —
  ``user_input`` (``resolve.inherit_cargo_provenance``). Отдельного хранения не нужно: карта происхождения уже
  лежит в сохранённом результате (``resolved.provenance_map``).
- Расчёт выполняет то же ядро, что ``POST /calculate``: ``CalcInputs`` → ``resolve.from_calc_inputs`` →
  ``engine.calculate``. Ядро вызывается через модуль (``engine.calculate``), чтобы тесты могли его подменить.
- Демо-расчёт (``seed_key = demo-1``, ``seed/demo_order.json``) создаётся при старте идемпотентно; если ядро
  ещё не готово или расчёт упал — остаётся черновиком и досчитывается при следующем старте или обращении.
"""

from dataclasses import dataclass
import json
import logging
from pathlib import Path
from typing import Any
import uuid

import httpx
from pydantic import ValidationError

from app.api.errors import ApiError, conflict, not_found, validation_error, validation_error_from_pydantic
from app.config import Settings
from app.data.reference import SEED_DIR, ReferenceDataError, point_by_id
from app.domain import engine, scenarios
from app.domain.models import (
    CalcInputs,
    CalculationResult,
    CalculationSummary,
    ErrorField,
    DroneRouteRecord,
    chosen_drone_route,
    OrderCreate,
    OrderDetail,
    OrderDraft,
    OrderSummary,
    OrderUpdate,
    Provenance,
    Reference,
    Scenario,
    ScenarioDiff,
    ScenarioUpdate,
    SimulationSummary,
    VehicleBrief,
    VehicleBriefs,
)
from app.services import resolve
from app.storage import repo
from app.storage.db import connection

log = logging.getLogger("polet.orders")

DEMO_SEED_KEY = "demo-1"
DEMO_PATH = SEED_DIR / "demo_order.json"
SCENARIO_NAMES = {"base": "Базовый", "cautious": "Осторожный"}
DEFAULT_TITLE = "Новый расчёт"

DEMO_CARGO_PROVENANCE = Provenance(
    kind="synthetic",
    source_id="polet-model",
    note="Демонстрационный пример: груз, готовность и срок условные",
)

# ---------------------------------------------------------------------------
# Ядро
# ---------------------------------------------------------------------------


def run_engine(resolved: Any) -> CalculationResult:
    """Вызвать ядро. Пока ядро не реализовано — 501 вместо 500."""
    try:
        return engine.calculate(resolved)
    except NotImplementedError as exc:
        raise ApiError("not_implemented", "Расчётное ядро ещё не готово (задача T1A)") from exc


def calculate_inputs(
    settings: Settings,
    reference: Reference,
    inputs: CalcInputs,
    *,
    transport: httpx.BaseTransport | None = None,
    prefix: str = "",
    cargo_provenance: Provenance = resolve.USER_INPUT,
    previous: CalculationResult | None = None,
) -> CalculationResult:
    """``CalcInputs`` → ``CalculationResult`` без сохранения (``POST /calculate`` и все операции расчётов).

    ``previous`` — прошлый результат пересчитываемого сценария: грузы, которые не изменились, сохраняют его
    метки происхождения (например, ``synthetic`` у демо-расчёта), изменённые получают ``user_input``.
    """
    resolved = resolve.from_calc_inputs(
        settings,
        reference,
        inputs,
        transport=transport,
        prefix=prefix,
        cargo_provenance=cargo_provenance,
        previous=previous.resolved if previous is not None else None,
    )
    return run_engine(resolved)


# ---------------------------------------------------------------------------
# Черновик и входы
# ---------------------------------------------------------------------------

# Ключи, у которых null — значение, а не «не заполнено» (см. OrderDraft).
_NULL_IS_VALUE = ("return_cargo", "downtime_rate_rub_per_min")


def _draft_dict(draft: OrderDraft | dict[str, Any]) -> dict[str, Any]:
    if isinstance(draft, OrderDraft):
        return draft.model_dump(mode="json")
    return OrderDraft.model_validate(draft).model_dump(mode="json")


def calc_payload(draft: OrderDraft | dict[str, Any]) -> dict[str, Any]:
    """Черновик → данные для проверки как ``CalcInputs``: незаполненные поля опускаются, чтобы ошибка
    была «Обязательное поле» у конкретного пути, а не «Нужен объект»."""
    data = _draft_dict(draft)
    out: dict[str, Any] = {}
    for key, value in data.items():
        if key in ("forward", "return_cargo") and isinstance(value, dict):
            value = {k: v for k, v in value.items() if v is not None}
        if value is None and key not in _NULL_IS_VALUE:
            continue
        out[key] = value
    return out


def inputs_from_draft(draft: OrderDraft | dict[str, Any], prefix: str) -> CalcInputs:
    """Проверить черновик как ``CalcInputs``; ошибки — 422 с путями ``<prefix>.<поле>``."""
    try:
        return CalcInputs.model_validate(calc_payload(draft))
    except ValidationError as exc:
        raise validation_error_from_pydantic(exc, prefix) from exc


def _normalized(inputs: dict[str, Any] | None) -> dict[str, Any] | None:
    if inputs is None:
        return None
    try:
        return _draft_dict(inputs)
    except ValidationError:
        return None


def _check_draft_refs(reference: Reference, draft: OrderDraft, prefix: str) -> None:
    """Черновик может быть неполным, но заполненные ссылки на справочник должны существовать."""
    errors: list[ErrorField] = []
    if draft.origin_id is not None and point_by_id(reference, draft.origin_id) is None:
        errors.append(ErrorField(path=f"{prefix}.origin_id", message=f"Неизвестный пункт отправления: {draft.origin_id}"))
    if draft.destination_id is not None and point_by_id(reference, draft.destination_id) is None:
        errors.append(
            ErrorField(path=f"{prefix}.destination_id", message=f"Неизвестный пункт назначения: {draft.destination_id}")
        )
    elif draft.destination_id is not None and draft.destination_id == draft.origin_id:
        errors.append(
            ErrorField(path=f"{prefix}.destination_id", message="Пункты отправления и назначения должны различаться")
        )
    if draft.drone_id is not None:
        vehicle = next((v for v in reference.vehicles if v.id == draft.drone_id), None)
        if vehicle is None or vehicle.mode != "drone":
            errors.append(ErrorField(path=f"{prefix}.drone_id", message=f"Неизвестный дрон: {draft.drone_id}"))
    if errors:
        raise validation_error(errors)


def auto_title(reference: Reference, origin_id: str | None, destination_id: str | None) -> str:
    origin = point_by_id(reference, origin_id) if origin_id else None
    destination = point_by_id(reference, destination_id) if destination_id else None
    if origin is None or destination is None:
        return DEFAULT_TITLE
    return f"{origin.name} → {destination.name}"


def _clean_title(title: str | None) -> str | None:
    title = (title or "").strip()
    return title or None


# ---------------------------------------------------------------------------
# Сборка моделей ответа
# ---------------------------------------------------------------------------


def _result(row: repo.ScenarioRow) -> CalculationResult | None:
    if row.result is None:
        return None
    try:
        return CalculationResult.model_validate(row.result)
    except ValidationError:
        log.warning("Сохранённый результат сценария %s не соответствует контракту и не показывается", row.id)
        return None


def _scenario_model(row: repo.ScenarioRow) -> Scenario:
    result = _result(row)
    current = _normalized(row.inputs)
    computed = _normalized(row.result_inputs)
    return Scenario(
        id=row.id,
        kind=row.kind,  # type: ignore[arg-type]
        name=row.name,
        inputs=OrderDraft.model_validate(current or {}),
        result=result,
        result_matches_inputs=result is not None and current is not None and current == computed,
        formula_version=row.formula_version if result is not None else None,
        calculated_at=row.calculated_at if result is not None else None,
        updated_at=row.updated_at,
    )


def _simulation(brief: repo.SimulationBrief | None) -> SimulationSummary | None:
    if brief is None:
        return None
    try:
        return SimulationSummary(
            id=brief.id,
            scenario_id=brief.scenario_id,
            plan_id=brief.plan_id,
            status=brief.status,  # type: ignore[arg-type]
            updated_at=brief.updated_at,
        )
    except ValidationError:
        return None


def _detail(conn: Any, order: repo.OrderRow) -> OrderDetail:
    scenarios = repo.list_scenarios(conn, order.id)
    return OrderDetail(
        id=order.id,
        title=order.title,
        is_demo=order.seed_key == DEMO_SEED_KEY,
        status=order.status,  # type: ignore[arg-type]
        created_at=order.created_at,
        updated_at=order.updated_at,
        scenarios=[_scenario_model(s) for s in scenarios],
        last_simulation=_simulation(repo.last_order_simulation(conn, order.id)),
    )


def _brief(result: CalculationResult) -> VehicleBriefs:
    def one(v: Any) -> VehicleBrief:
        return VehicleBrief(
            status=v.status,
            last_forward_delivery_s=v.last_forward_delivery_s,
            cost_total_rub=v.cost_total_rub,
            total_with_downtime_rub=v.total_with_downtime_rub,
        )

    return VehicleBriefs(drone=one(result.vehicles.drone), car=one(result.vehicles.car), helicopter=one(result.vehicles.helicopter))


def _drone_route_record(reference: Reference, result: CalculationResult) -> DroneRouteRecord:
    """Маршрут дрона для журнала. В снимке, сохранённом до появления обхода, обхода нет: расчёт шёл по прямой,
    а был ли выбор — по текущим модельным зонам без связи из справочника."""
    record = chosen_drone_route(result)
    if record.had_choice:
        return record
    air = resolve.air_route_for(reference, result.resolved.origin, result.resolved.destination)
    return DroneRouteRecord(route="direct", had_choice=air.detour is not None)


def _summary(conn: Any, order: repo.OrderRow, reference: Reference) -> OrderSummary:
    base = repo.get_scenario_by_kind(conn, order.id, "base")
    inputs = (base.inputs if base else {}) or {}
    result = _result(base) if base else None
    last = None
    if base is not None and result is not None:
        last = CalculationSummary(
            scenario_id=base.id,
            calculated_at=result.calculated_at,
            formula_version=result.formula_version,
            recommended_mode=result.recommendation.mode,
            vehicles=_brief(result),
            drone_route=_drone_route_record(reference, result),
        )
    return OrderSummary(
        id=order.id,
        title=order.title,
        is_demo=order.seed_key == DEMO_SEED_KEY,
        status=order.status,  # type: ignore[arg-type]
        origin_id=inputs.get("origin_id"),
        destination_id=inputs.get("destination_id"),
        created_at=order.created_at,
        updated_at=order.updated_at,
        last_calculation=last,
        last_simulation=_simulation(repo.last_order_simulation(conn, order.id)),
    )


def _require_order(conn: Any, order_id: str) -> repo.OrderRow:
    order = repo.get_order(conn, order_id)
    if order is None:
        raise not_found(f"Расчёт {order_id} не найден")
    return order


def _require_scenario(conn: Any, order_id: str, scenario_id: str) -> repo.ScenarioRow:
    scenario = repo.get_scenario(conn, order_id, scenario_id)
    if scenario is None:
        raise not_found(f"Сценарий {scenario_id} не найден в расчёте")
    return scenario


def _require_base(conn: Any, order_id: str) -> repo.ScenarioRow:
    base = repo.get_scenario_by_kind(conn, order_id, "base")
    if base is None:  # создаётся вместе с расчётом; отсутствие — повреждённая запись
        raise not_found("У расчёта нет базового сценария")
    return base


def _inputs_json(inputs: CalcInputs) -> dict[str, Any]:
    return inputs.model_dump(mode="json")


# ---------------------------------------------------------------------------
# Операции
# ---------------------------------------------------------------------------


def list_orders(settings: Settings, reference: Reference, transport: httpx.BaseTransport | None = None) -> list[OrderSummary]:
    ensure_demo_calculated(settings, reference, transport)
    with connection(settings.db_path) as conn:
        return [_summary(conn, o, reference) for o in repo.list_orders(conn)]


def get_order(
    settings: Settings, reference: Reference, order_id: str, transport: httpx.BaseTransport | None = None
) -> OrderDetail:
    with connection(settings.db_path) as conn:
        order = _require_order(conn, order_id)
    if order.seed_key == DEMO_SEED_KEY:
        ensure_demo_calculated(settings, reference, transport)
    with connection(settings.db_path) as conn:
        return _detail(conn, _require_order(conn, order_id))


def create_order(
    settings: Settings, reference: Reference, body: OrderCreate, transport: httpx.BaseTransport | None = None
) -> OrderDetail:
    result: CalculationResult | None = None
    inputs_json: dict[str, Any]
    if body.calculate:
        inputs = inputs_from_draft(body.draft, "draft")
        result = calculate_inputs(settings, reference, inputs, transport=transport, prefix="draft")
        inputs_json = _inputs_json(inputs)
    else:
        _check_draft_refs(reference, body.draft, "draft")
        inputs_json = _draft_dict(body.draft)
    title = _clean_title(body.title) or auto_title(reference, body.draft.origin_id, body.draft.destination_id)
    order_id = str(uuid.uuid4())
    scenario_id = str(uuid.uuid4())
    now = repo.utc_now()
    with connection(settings.db_path) as conn:
        repo.insert_order(conn, order_id, title, "calculated" if result else "draft", now)
        repo.insert_scenario(conn, scenario_id, order_id, "base", SCENARIO_NAMES["base"], inputs_json, now)
        if result is not None:
            repo.save_scenario_result(
                conn,
                scenario_id,
                inputs=inputs_json,
                result=result.model_dump(mode="json"),
                formula_version=result.formula_version,
                calculated_at=result.calculated_at,
                now=now,
            )
        return _detail(conn, _require_order(conn, order_id))


def update_order(settings: Settings, reference: Reference, order_id: str, body: OrderUpdate) -> OrderDetail:
    """Название и/или черновик базового сценария, без пересчёта. Пустое название — автоматическое."""
    if body.draft is not None:
        _check_draft_refs(reference, body.draft, "draft")
    now = repo.utc_now()
    with connection(settings.db_path) as conn:
        order = _require_order(conn, order_id)
        base = _require_base(conn, order_id)
        new_title: str | None = None
        if "title" in body.model_fields_set:
            draft_points = body.draft if body.draft is not None else OrderDraft.model_validate(_normalized(base.inputs) or {})
            new_title = _clean_title(body.title) or auto_title(
                reference, draft_points.origin_id, draft_points.destination_id
            )
        if body.draft is not None:
            repo.update_scenario_inputs(conn, base.id, _draft_dict(body.draft), now)
        repo.update_order(conn, order.id, now, title=new_title)
        return _detail(conn, _require_order(conn, order_id))


def delete_order(settings: Settings, order_id: str) -> None:
    with connection(settings.db_path) as conn:
        order = _require_order(conn, order_id)
        if order.seed_key == DEMO_SEED_KEY:
            raise conflict("Демо-расчёт удалить нельзя")
        repo.delete_order(conn, order.id)


def calculate_order(
    settings: Settings,
    reference: Reference,
    order_id: str,
    inputs: CalcInputs | None,
    transport: httpx.BaseTransport | None = None,
) -> OrderDetail:
    """Рассчитать и сохранить базовый сценарий: с новыми входами или по сохранённому черновику."""
    with connection(settings.db_path) as conn:
        _require_order(conn, order_id)
        base = _require_base(conn, order_id)
    prefix = "inputs"
    if inputs is None:
        inputs = inputs_from_draft(base.inputs, "draft")
        prefix = "draft"
    result = calculate_inputs(settings, reference, inputs, transport=transport, prefix=prefix, previous=_result(base))
    return _save_result(settings, order_id, base.id, inputs, result, is_base=True)


def confirm_order(settings: Settings, order_id: str) -> OrderDetail:
    """Подтвердить расчёт: записать в журнал. Нужен актуальный результат базового сценария — иначе 409."""
    now = repo.utc_now()
    with connection(settings.db_path) as conn:
        order = _require_order(conn, order_id)
        base = _scenario_model(_require_base(conn, order_id))
        if base.result is None or not base.result_matches_inputs:
            raise conflict("Сначала рассчитайте: подтвердить можно только актуальный расчёт")
        if order.status != "confirmed":
            repo.update_order(conn, order.id, now, status="confirmed")
        return _detail(conn, _require_order(conn, order_id))


def _save_result(
    settings: Settings,
    order_id: str,
    scenario_id: str,
    inputs: CalcInputs,
    result: CalculationResult,
    *,
    is_base: bool,
    name: str | None = None,
) -> OrderDetail:
    now = repo.utc_now()
    data = _inputs_json(inputs)
    with connection(settings.db_path) as conn:
        order = _require_order(conn, order_id)
        previous = repo.get_scenario(conn, order_id, scenario_id)
        # Подтверждение относится к конкретному расчёту: пересчёт с теми же входами его сохраняет, с другими — снимает.
        keep_confirmed = (
            is_base
            and order.status == "confirmed"
            and previous is not None
            and _normalized(previous.result_inputs) == _normalized(data)
        )
        repo.save_scenario_result(
            conn,
            scenario_id,
            inputs=data,
            result=result.model_dump(mode="json"),
            formula_version=result.formula_version,
            calculated_at=result.calculated_at,
            now=now,
            name=name,
        )
        status = ("confirmed" if keep_confirmed else "calculated") if is_base else None
        repo.update_order(conn, order_id, now, status=status)
        return _detail(conn, _require_order(conn, order_id))


def create_cautious_scenario(
    settings: Settings, reference: Reference, order_id: str, transport: httpx.BaseTransport | None = None
) -> OrderDetail:
    with connection(settings.db_path) as conn:
        _require_order(conn, order_id)
        if repo.get_scenario_by_kind(conn, order_id, "cautious") is not None:
            raise conflict("Осторожный сценарий уже создан")
        base_row = _require_base(conn, order_id)
    base = _scenario_model(base_row)
    if base.result is None or not base.result_matches_inputs or base_row.result_inputs is None:
        raise conflict("Сначала рассчитайте базовый сценарий")
    inputs = scenarios.make_cautious(
        CalcInputs.model_validate(base_row.result_inputs), scenarios.cautious_weather(reference.weather_presets)
    )
    result = calculate_inputs(settings, reference, inputs, transport=transport, prefix="inputs", previous=base.result)
    scenario_id = str(uuid.uuid4())
    now = repo.utc_now()
    data = _inputs_json(inputs)
    with connection(settings.db_path) as conn:
        _require_order(conn, order_id)
        if not repo.insert_scenario(conn, scenario_id, order_id, "cautious", SCENARIO_NAMES["cautious"], data, now):
            raise conflict("Осторожный сценарий уже создан")
        repo.save_scenario_result(
            conn,
            scenario_id,
            inputs=data,
            result=result.model_dump(mode="json"),
            formula_version=result.formula_version,
            calculated_at=result.calculated_at,
            now=now,
        )
        repo.update_order(conn, order_id, now)
        return _detail(conn, _require_order(conn, order_id))


def update_scenario(
    settings: Settings,
    reference: Reference,
    order_id: str,
    scenario_id: str,
    body: ScenarioUpdate,
    transport: httpx.BaseTransport | None = None,
) -> OrderDetail:
    with connection(settings.db_path) as conn:
        _require_order(conn, order_id)
        scenario = _require_scenario(conn, order_id, scenario_id)
    result = calculate_inputs(
        settings, reference, body.inputs, transport=transport, prefix="inputs", previous=_result(scenario)
    )
    return _save_result(
        settings,
        order_id,
        scenario.id,
        body.inputs,
        result,
        is_base=scenario.kind == "base",
        name=_clean_title(body.name),
    )


def diff_scenarios(settings: Settings, order_id: str, a_id: str, b_id: str) -> ScenarioDiff:
    """Различия текущих входов двух сценариев (пути относительно ``CalcInputs``) и разности итогов дрона.

    Результаты берутся так же, как в ``OrderDetail``: сохранённый результат отдаётся и тогда, когда входы
    изменены после расчёта (``result_matches_inputs = false``, флаг передаётся в ``results``).
    """
    with connection(settings.db_path) as conn:
        _require_order(conn, order_id)
        a = _scenario_model(_require_scenario(conn, order_id, a_id))
        b = _scenario_model(_require_scenario(conn, order_id, b_id))
    differences = scenarios.diff_inputs(a.inputs, b.inputs)
    results = scenarios.diff_results(
        a.result, b.result, a_matches_inputs=a.result_matches_inputs, b_matches_inputs=b.result_matches_inputs
    )
    return ScenarioDiff(a_id=a.id, b_id=b.id, differences=differences, count=len(differences), results=results)


# ---------------------------------------------------------------------------
# Демо-расчёт
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class DemoOrder:
    seed_key: str
    title: str
    inputs: CalcInputs


def load_demo_order(reference: Reference, path: Path = DEMO_PATH) -> DemoOrder:
    """Прочитать и проверить ``demo_order.json``: входы — валидный ``CalcInputs`` со ссылками на справочник."""
    if not path.is_file():
        raise ReferenceDataError(f"Не найден файл демо-расчёта: {path}")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        demo = DemoOrder(seed_key=str(raw["seed_key"]), title=str(raw["title"]), inputs=CalcInputs.model_validate(raw["inputs"]))
    except (ValueError, KeyError, TypeError) as exc:
        raise ReferenceDataError(f"{path.name}: некорректный демо-расчёт: {exc}") from exc
    try:
        resolve.check_refs(
            reference,
            origin_id=demo.inputs.origin_id,
            destination_id=demo.inputs.destination_id,
            drone_id=demo.inputs.drone_id,
        )
    except ApiError as exc:
        raise ReferenceDataError(f"{path.name}: " + "; ".join(f"{f.path}: {f.message}" for f in exc.fields)) from exc
    return demo


def seed_demo_order(
    settings: Settings, reference: Reference, demo: DemoOrder, transport: httpx.BaseTransport | None = None
) -> None:
    """Создать демо-расчёт, если его нет (``ON CONFLICT(seed_key) DO NOTHING``), и попытаться рассчитать.
    Пользовательские данные и уже существующий демо-расчёт не меняются. Не бросает из-за ядра."""
    now = repo.utc_now()
    with connection(settings.db_path) as conn:
        order_id = str(uuid.uuid4())
        if repo.insert_order(conn, order_id, demo.title, "draft", now, seed_key=demo.seed_key):
            repo.insert_scenario(
                conn, str(uuid.uuid4()), order_id, "base", SCENARIO_NAMES["base"], _inputs_json(demo.inputs), now
            )
    ensure_demo_calculated(settings, reference, transport)


def ensure_demo_calculated(settings: Settings, reference: Reference, transport: httpx.BaseTransport | None = None) -> None:
    """Досчитать демо-расчёт, если у его базового сценария ещё нет результата. Сбой — в журнал, не наружу."""
    with connection(settings.db_path) as conn:
        order = repo.get_order_by_seed(conn, DEMO_SEED_KEY)
        if order is None:
            return
        base = repo.get_scenario_by_kind(conn, order.id, "base")
    if base is None or base.result is not None:
        return
    try:
        inputs = inputs_from_draft(base.inputs, "draft")
        result = calculate_inputs(
            settings, reference, inputs, transport=transport, cargo_provenance=DEMO_CARGO_PROVENANCE
        )
        _save_result(settings, order.id, base.id, inputs, result, is_base=True)
    except ApiError as exc:
        log.warning("Демо-расчёт пока не рассчитан: %s", exc.message)
    except Exception:  # noqa: BLE001 — сервер должен стартовать при любом сбое ядра
        log.exception("Демо-расчёт пока не рассчитан: ошибка расчёта")
