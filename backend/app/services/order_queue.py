"""Расчёт → очередь (ARCHITECTURE §15.10, P1).

``POST /orders/{id}/requests`` создаёт из грузов рассчитанного базового сценария заявки: прямую (А → Б) и, если
есть обратный груз, связанную обратную (Б → А, ``linked_forward_request_id`` — прямая). Правила:

- приоритет — «Плановая»; простой — из расчёта: ``causes_downtime = downtime_applies``, ставка — из расчёта при
  простое, иначе ``null``;
- отсчёт относительных минут — от момента создания заявки, то есть от часов сценария (дополнение §4: «относительные
  минуты готовности пересчитывать от времени создания заявки»; новая заявка получает ``created_at`` по часам
  сценария, §15.3). ``ready_at = часы + ready_after_min``; срок обеих заявок — ``часы + deadline_h``;
- тип груза — по названию из пресетов справочника (детали, расходники, пробы), иначе «Прочее»;
- происхождение — ``synthetic`` у демо-расчёта, иначе ``user_input``;
- повторная отправка ничего не создаёт и возвращает уже созданные заявки (``UNIQUE(source_order_id,
  source_direction)``); черновик без расчёта (или с входами, изменёнными после расчёта) — 409, остаётся черновиком.

Всё — в одной транзакции ``BEGIN IMMEDIATE``.
"""

from datetime import datetime, timedelta

from pydantic import ValidationError

from app.api.errors import conflict, field_error, not_found, validation_error_from_pydantic
from app.config import Settings
from app.domain import queue
from app.domain.models import (
    CalcInputs,
    CargoKind,
    OrderDraft,
    ProvenanceKind,
    Reference,
    RequestCreate,
    RequestRow,
)
from app.services import clock as clock_service
from app.services.orders import DEMO_SEED_KEY
from app.storage import plans_repo, repo, requests_repo

_KIND_BY_PRESET: dict[str, CargoKind] = {
    "sensors": "part",
    "spare-parts": "part",
    "consumables": "consumable",
    "oil-sample": "sample",
    "water-sample": "sample",
}


def _cargo_kind(reference: Reference, name: str) -> CargoKind:
    preset = next((p for p in reference.cargo_presets if p.name.strip().casefold() == name.strip().casefold()), None)
    return _KIND_BY_PRESET.get(preset.id, "other") if preset is not None else "other"


def _calculated_inputs(row: repo.ScenarioRow | None) -> CalcInputs:
    """Входы, по которым рассчитан базовый сценарий; 409, если расчёта нет или входы изменены после него."""
    if row is None or row.result is None or row.result_inputs is None:
        raise conflict("Расчёт не выполнен — отправить грузы в очередь нельзя. Сначала рассчитайте его")
    try:
        computed = CalcInputs.model_validate(row.result_inputs)
    except ValidationError as exc:
        raise conflict("Сохранённые входы расчёта не соответствуют контракту — пересчитайте расчёт") from exc
    try:
        current = OrderDraft.model_validate(row.inputs or {}).model_dump(mode="json")
    except ValidationError:
        current = None
    if current != OrderDraft.model_validate(row.result_inputs).model_dump(mode="json"):
        raise conflict("Входы расчёта изменены после расчёта — пересчитайте его, чтобы отправить грузы в очередь")
    return computed


def _fields(inputs: CalcInputs, reference: Reference, now: datetime) -> list[tuple[str, RequestCreate]]:
    deadline_at = now + timedelta(hours=inputs.deadline_h)
    rate = inputs.downtime_rate_rub_per_min if inputs.downtime_applies else None
    common = {
        "recipient_unit": None,
        "deadline_at": deadline_at,
        "priority": "routine",
        "reason": None,
        "causes_downtime": inputs.downtime_applies,
        "downtime_rate_rub_per_min": rate,
    }
    f = inputs.forward
    out: list[tuple[str, dict[str, object]]] = [(
        "forward",
        {
            **common,
            "origin_id": inputs.origin_id,
            "destination_id": inputs.destination_id,
            "cargo": {"name": f.name, "kind": _cargo_kind(reference, f.name), "units": f.units,
                      "weight_kg": f.weight_kg, "divisible": f.divisible},
            "ready_at": now + timedelta(minutes=f.ready_after_min),
        },
    )]
    r = inputs.return_cargo
    if r is not None:
        out.append((
            "return",
            {
                **common,
                "origin_id": inputs.destination_id,
                "destination_id": inputs.origin_id,
                "cargo": {"name": r.name, "kind": _cargo_kind(reference, r.name), "units": r.units,
                          "weight_kg": r.weight_kg, "divisible": r.divisible},
                "ready_at": now + timedelta(minutes=r.ready_after_min),
            },
        ))
    result: list[tuple[str, RequestCreate]] = []
    for direction, data in out:
        prefix = "forward" if direction == "forward" else "return_cargo"
        if data["ready_at"] >= deadline_at:  # type: ignore[operator]
            raise field_error(
                f"{prefix}.ready_after_min",
                "Груз готов не раньше срока доставки — заявку с таким сроком создать нельзя. Измените готовность или срок",
            )
        try:
            result.append((direction, RequestCreate.model_validate(data)))
        except ValidationError as exc:
            raise validation_error_from_pydantic(exc, prefix=prefix) from exc
    return result


def send_order_to_queue(settings: Settings, reference: Reference, order_id: str) -> tuple[list[RequestRow], bool]:
    """Создать заявки из расчёта. Возвращает строки (прямая, затем обратная) и признак «созданы сейчас»."""
    with plans_repo.immediate(settings.db_path) as conn:
        order = repo.get_order(conn, order_id)
        if order is None:
            raise not_found(f"Расчёт {order_id} не найден")
        now = clock_service.read_clock(conn, settings.scenario_clock)
        existing = requests_repo.list_by_source_order(conn, order_id)
        if existing:
            return [queue.to_row(r, now) for r in existing], False
        inputs = _calculated_inputs(repo.get_scenario_by_kind(conn, order_id, "base"))
        provenance: ProvenanceKind = "synthetic" if order.seed_key == DEMO_SEED_KEY else "user_input"
        wall = clock_service.wall_now()
        forward_id: int | None = None
        for direction, fields in _fields(inputs, reference, now):
            new_id = requests_repo.insert(
                conn, fields, created_at=now, updated_at=wall, provenance_kind=provenance,
                linked_forward_request_id=forward_id if direction == "return" else None,
                source_order_id=order_id, source_direction=direction,
            )
            assert new_id is not None
            if direction == "forward":
                forward_id = new_id
        created = requests_repo.list_by_source_order(conn, order_id)
        return [queue.to_row(r, now) for r in created], True
