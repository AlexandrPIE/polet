"""Сообщение о происшествии через чат с DeepSeek (ARCHITECTURE §17.4).

Поток:

1. ``create`` / ``add_message`` — сообщение пользователя сохраняется сразу, без обращения к модели. Первое сообщение
   создаёт запись очереди «Требует уточнения». ``operation_id`` (UNIQUE) — повтор запроса возвращает то же
   происшествие и не создаёт второе сообщение.
2. ``process`` — модель разбирает всю историю происшествия и возвращает поля с цитатами. Сбой модели не трогает
   сообщения: запись получает ``processing = failed`` с причиной, обработку можно повторить.
3. Сервер, а не модель, решает, чему верить:
   - значение «из сообщения пользователя» — только если цитата есть в сообщениях пользователя, а числа и время
     из значения есть в цитате; иначе это «предположение модели»;
   - поля, исправленные человеком, модель не перезаписывает;
   - время разбирается относительно часов сценария (+09:00); «до 14:00» без даты получает дату часов сценария
     (или следующий день, если время уже прошло) с отметкой «дата принята» — её можно исправить;
   - список недостающих полей считает сервер.
4. Когда обязательных сведений достаточно, в той же транзакции ``BEGIN IMMEDIATE`` создаётся открытая заявка
   (``RequestCreate`` и те же проверки, что у формы) и записывается связь ``incidents.request_id`` (UNIQUE).
   Параллельная обработка и новые сообщения после этого заявку повторно не создают.
"""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
import json
import re
import sqlite3
from typing import Any

import httpx
from pydantic import ValidationError

from app.api.errors import ApiError, conflict_at, not_found, validation_error
from app.config import Settings
from app.data.reference import point_by_id
from app.domain import queue
from app.domain.models import (
    AiCallError,
    ErrorField,
    IncidentBoolField,
    IncidentCargoKindField,
    IncidentCreate,
    IncidentDetail,
    IncidentFields,
    IncidentFieldsUpdate,
    IncidentIntField,
    IncidentList,
    IncidentMessageCreate,
    IncidentMissing,
    IncidentNumberField,
    IncidentPointField,
    IncidentPriorityField,
    IncidentStatus,
    IncidentSummary,
    IncidentTextField,
    IncidentTimeField,
    Reference,
    RequestCargo,
    RequestCreate,
)
from app.services import clock as clock_service
from app.services import deepseek_client
from app.services.deepseek_client import DeepSeekError
from app.storage import ai_repo, requests_repo
from app.storage.db import connection
from app.storage.plans_repo import immediate

PROMPT_VERSION = "incident-2"
CONFIRMED = ("user_message", "human_confirmed", "derived")

LABELS: dict[str, str] = {
    "what_happened": "Что произошло",
    "site_id": "Площадка — куда доставить",
    "origin_id": "Откуда отправить",
    "cargo_name": "Груз или деталь",
    "cargo_kind": "Вид груза",
    "units": "Количество мест",
    "weight_kg": "Масса, кг",
    "divisible": "Можно везти места разными рейсами",
    "ready_at": "Груз готов к отправке",
    "deadline_at": "Срок доставки",
    "priority": "Приоритет",
    "causes_downtime": "Есть ли простой производства",
    "downtime_rate_rub_per_min": "Стоимость простоя, ₽/мин",
    "return_cargo": "Обратный груз",
}

_TEXT_FIELDS = ("what_happened", "cargo_name", "return_cargo")
_POINT_FIELDS = ("site_id", "origin_id")
_TIME_FIELDS = ("ready_at", "deadline_at")


def empty_fields() -> IncidentFields:
    blank: dict[str, Any] = {"value": None, "source": None, "evidence": None, "note": None}
    return IncidentFields(
        what_happened=IncidentTextField(**blank),
        site_id=IncidentPointField(**blank),
        origin_id=IncidentPointField(**blank),
        cargo_name=IncidentTextField(**blank),
        cargo_kind=IncidentCargoKindField(**blank),
        units=IncidentIntField(**blank),
        weight_kg=IncidentNumberField(**blank),
        divisible=IncidentBoolField(**blank),
        ready_at=IncidentTimeField(**blank, assumed_date=False),
        deadline_at=IncidentTimeField(**blank, assumed_date=False),
        priority=IncidentPriorityField(**blank),
        causes_downtime=IncidentBoolField(**blank),
        downtime_rate_rub_per_min=IncidentNumberField(**blank),
        return_cargo=IncidentTextField(**blank),
    )


# ---------------------------------------------------------------------------
# Цитаты и время
# ---------------------------------------------------------------------------


def _norm(text: str) -> str:
    text = text.lower().replace("ё", "е").replace(" ", " ")
    text = re.sub(r"[^\w\s:.,]", " ", text)
    return " ".join(text.split()).strip(" .,:")


def evidence_found(evidence: str | None, user_texts: Sequence[str]) -> bool:
    """Цитата (после нормализации регистра, пробелов, кавычек) есть в одном из сообщений пользователя."""
    if not evidence:
        return False
    ev = _norm(evidence)
    return len(ev) >= 2 and any(ev in _norm(t) for t in user_texts)


_WORD_NUMBERS = {"один": 1, "одна": 1, "одно": 1, "два": 2, "две": 2, "три": 3, "четыре": 4, "пять": 5, "шесть": 6}


def numbers_in(text: str) -> list[float]:
    t = re.sub(r"(?<=\d)[  ](?=\d{3}(?!\d))", "", text)
    out = [float(m.replace(",", ".")) for m in re.findall(r"\d+(?:[.,]\d+)?", t)]
    for word in re.findall(r"[а-яё]+", t.lower()):
        if word in _WORD_NUMBERS:
            out.append(float(_WORD_NUMBERS[word]))
    return out


def _number_backed(value: float, evidence: str) -> bool:
    return any(abs(n - value) < 1e-9 for n in numbers_in(evidence))


_TIME_RE = re.compile(r"^\s*(\d{1,2})(?:[:.\s](\d{2}))?\s*$")


def parse_hhmm(raw: str | None) -> time | None:
    if not raw:
        return None
    m = _TIME_RE.match(raw)
    if not m:
        return None
    hour, minute = int(m.group(1)), int(m.group(2) or 0)
    if hour > 23 or minute > 59:
        return None
    return time(hour, minute)


def resolve_time(
    spec: dict[str, Any], clock: datetime, *, deadline: bool, user_texts: Sequence[str]
) -> tuple[datetime | None, bool, bool, str | None]:
    """Описание времени от модели → (момент, дата принята, подтверждено цитатой, пояснение)."""
    evidence = spec.get("evidence") if isinstance(spec.get("evidence"), str) else None
    backed = bool(spec.get("stated", True)) and evidence_found(evidence, user_texts)
    ev = _norm(evidence or "")
    if spec.get("is_now") is True:
        return clock, False, backed, "Сейчас — по часам сценария"
    t = parse_hhmm(spec.get("time") if isinstance(spec.get("time"), str) else None)
    if t is None:
        return None, False, False, None
    if backed and not any(abs(n - t.hour) < 1e-9 for n in numbers_in(ev)):
        backed = False
    day: date | None = None
    raw_date = spec.get("date") if isinstance(spec.get("date"), str) else None
    if raw_date:
        try:
            day = date.fromisoformat(raw_date)
        except ValueError:
            day = None
    today = clock.date()
    if day is not None:
        if "сегодня" in ev:
            day = today
        elif "послезавтра" in ev:
            day = today + timedelta(days=2)
        elif "завтра" in ev:
            day = today + timedelta(days=1)
        elif not any(int(n) == day.day for n in numbers_in(ev) if n != t.hour):
            day = None  # дата не названа пользователем — модель её не придумывает
    if day is not None:
        return datetime.combine(day, t, tzinfo=clock.tzinfo), False, backed, None
    moment = datetime.combine(today, t, tzinfo=clock.tzinfo)
    if deadline and moment <= clock:
        moment += timedelta(days=1)
    note = f"Дата не названа — принята {moment:%d.%m.%Y} по часам сценария. Проверьте"
    return moment, True, backed, note


# ---------------------------------------------------------------------------
# Разбор ответа модели и слияние
# ---------------------------------------------------------------------------


def _field_spec(raw: Any) -> dict[str, Any] | None:
    return raw if isinstance(raw, dict) else None


def _candidate(name: str, raw: dict[str, Any], reference: Reference, user_texts: Sequence[str], clock: datetime) -> Any:
    """Кандидат поля из ответа модели (модель поля) или ``None``, если значения нет или оно неверного типа."""
    if name in _TIME_FIELDS:
        moment, assumed, backed, note = resolve_time(raw, clock, deadline=name == "deadline_at", user_texts=user_texts)
        if moment is None:
            return None
        source = "user_message" if backed else "model_suggestion"
        return IncidentTimeField(
            value=moment, source=source, evidence=raw.get("evidence") if backed else None, note=note, assumed_date=assumed
        )
    value = raw.get("value")
    if value is None:
        return None
    evidence = raw.get("evidence") if isinstance(raw.get("evidence"), str) else None
    backed = bool(raw.get("stated", True)) and evidence_found(evidence, user_texts)
    note: str | None = None
    try:
        if name in _TEXT_FIELDS:
            if not isinstance(value, str) or not value.strip():
                return None
            value = value.strip()[: 200 if name != "cargo_name" else 120]
            cls: Any = IncidentTextField
        elif name in _POINT_FIELDS:
            if not isinstance(value, str) or point_by_id(reference, value) is None:
                return None
            cls = IncidentPointField
        elif name == "cargo_kind":
            if value not in ("part", "consumable", "sample", "other"):
                return None
            cls = IncidentCargoKindField
            backed = False  # классификация — всегда предположение модели, если её не подтвердил человек
        elif name == "priority":
            if value not in ("emergency", "urgent", "routine"):
                return None
            cls = IncidentPriorityField
        elif name in ("divisible", "causes_downtime"):
            if not isinstance(value, bool):
                return None
            cls = IncidentBoolField
        elif name == "units":
            if isinstance(value, bool) or not isinstance(value, int | float) or value < 1 or int(value) != value:
                return None
            value = int(value)
            if backed and value != 1 and not _number_backed(value, evidence or ""):
                backed = False
            if backed and value == 1 and not _number_backed(1, evidence or ""):
                note = "Одно место — по формулировке сообщения"
            cls = IncidentIntField
        elif name in ("weight_kg", "downtime_rate_rub_per_min"):
            if isinstance(value, bool) or not isinstance(value, int | float) or value < 0:
                return None
            value = float(value)
            if name == "weight_kg" and value <= 0:
                return None
            if backed and not _number_backed(value, evidence or ""):
                backed = False
            cls = IncidentNumberField
        else:
            return None
        return cls(value=value, source="user_message" if backed else "model_suggestion", evidence=evidence if backed else None, note=note)
    except ValidationError:
        return None


def parse_extraction(data: dict[str, Any]) -> dict[str, Any]:
    fields = data.get("fields")
    if not isinstance(fields, dict):
        raise DeepSeekError("invalid_response", "В ответе модели нет объекта fields")

    def strings(key: str, limit: int, size: int) -> list[str]:
        raw = data.get(key)
        if raw is None:
            return []
        if not isinstance(raw, list):
            raise DeepSeekError("invalid_response", f"Поле {key} в ответе модели — не список")
        return [s.strip()[:size] for s in raw if isinstance(s, str) and s.strip()][:limit]

    reply = data.get("reply")
    return {
        "fields": fields,
        "part_suggestions": strings("part_suggestions", 5, 120),
        "questions": strings("questions", 5, 300),
        "reply": reply.strip()[:800] if isinstance(reply, str) and reply.strip() else None,
    }


def merge(
    current: IncidentFields, extracted: dict[str, Any], reference: Reference, user_texts: Sequence[str], clock: datetime
) -> IncidentFields:
    updates: dict[str, Any] = {}
    for name in LABELS:
        old = getattr(current, name)
        if old.source == "human_confirmed":
            continue
        raw = _field_spec(extracted.get("ready" if name == "ready_at" else "deadline" if name == "deadline_at" else name))
        if raw is None and name in _TIME_FIELDS:
            raw = _field_spec(extracted.get(name))
        if raw is None:
            continue
        cand = _candidate(name, raw, reference, user_texts, clock)
        if cand is None:
            continue
        if old.source in ("user_message", "derived") and cand.source == "model_suggestion":
            continue
        updates[name] = cand
    return derive(current.model_copy(update=updates))


def derive(fields: IncidentFields) -> IncidentFields:
    """Правила сервера: одно место — делимость не важна; без простоя — ставки нет."""
    updates: dict[str, Any] = {}
    if fields.units.value == 1 and fields.divisible.source != "human_confirmed":
        updates["divisible"] = IncidentBoolField(
            value=False, source="derived", evidence=None, note="Одно место: делить по рейсам нечего"
        )
    if fields.causes_downtime.value is False and fields.downtime_rate_rub_per_min.value is not None:
        updates["downtime_rate_rub_per_min"] = IncidentNumberField(
            value=None, source=None, evidence=None, note="Простоя нет — ставка не нужна"
        )
    return fields.model_copy(update=updates)


# ---------------------------------------------------------------------------
# Готовность к заявке
# ---------------------------------------------------------------------------


def missing_fields(fields: IncidentFields) -> list[IncidentMissing]:
    out: list[IncidentMissing] = []

    def need(name: str, reason: str) -> None:
        out.append(IncidentMissing(field=name, label=LABELS[name], reason=reason))

    blocking = ["site_id", "origin_id", "cargo_name", "units", "weight_kg", "ready_at", "deadline_at", "priority", "causes_downtime"]
    if fields.units.value is not None and fields.units.value > 1:
        blocking.append("divisible")
    for name in blocking:
        f = getattr(fields, name)
        if f.value is None:
            need(name, "Не указано")
        elif f.source not in CONFIRMED:
            need(name, "Предположение модели — подтвердите или исправьте")
    if fields.cargo_kind.value is None:
        need("cargo_kind", "Не определён")
    if fields.priority.value == "emergency" and not fields.what_happened.value:
        need("what_happened", "Для аварийной заявки нужна причина")
    if fields.site_id.value and fields.site_id.value == fields.origin_id.value:
        need("origin_id", "Пункт отправления совпадает с площадкой назначения")
    r, d = fields.ready_at.value, fields.deadline_at.value
    if r is not None and d is not None and d <= r:
        need("deadline_at", "Срок должен быть позже готовности груза")
    return out


def to_request_create(fields: IncidentFields) -> RequestCreate:
    rate = fields.downtime_rate_rub_per_min.value if fields.causes_downtime.value else None
    return RequestCreate(
        origin_id=fields.origin_id.value or "",
        destination_id=fields.site_id.value or "",
        recipient_unit=None,
        cargo=RequestCargo(
            name=fields.cargo_name.value or "",
            kind=fields.cargo_kind.value or "other",
            units=fields.units.value or 1,
            weight_kg=fields.weight_kg.value or 0,
            divisible=bool(fields.divisible.value),
        ),
        ready_at=fields.ready_at.value,  # type: ignore[arg-type]
        deadline_at=fields.deadline_at.value,  # type: ignore[arg-type]
        priority=fields.priority.value or "routine",
        reason=fields.what_happened.value,
        causes_downtime=bool(fields.causes_downtime.value),
        downtime_rate_rub_per_min=rate,
    )


def _try_convert(conn: sqlite3.Connection, incident_id: int, clock: datetime) -> int | None:
    """В открытой транзакции: если сведений достаточно и заявки ещё нет — создать её и связь. Вернуть номер."""
    row = ai_repo.get_incident(conn, incident_id)
    assert row is not None
    if row.request_id is not None or missing_fields(row.fields):
        return None
    try:
        body = to_request_create(row.fields)
    except ValidationError:
        return None
    wall = clock_service.wall_now()
    request_id = requests_repo.insert(conn, body, created_at=clock, updated_at=wall, provenance_kind="incident_chat")
    assert request_id is not None
    ok = ai_repo.update_incident(conn, incident_id, row.version, wall, request_id=request_id, status="converted")
    if not ok:
        raise RuntimeError("Происшествие изменилось внутри транзакции")
    ai_repo.insert_message(
        conn,
        incident_id,
        "system",
        f"Сведений достаточно — создана открытая заявка № {request_id}. Её можно спланировать из очереди.",
        wall,
    )
    return request_id


# ---------------------------------------------------------------------------
# Представление
# ---------------------------------------------------------------------------


def _title(row: ai_repo.IncidentRow, first_text: str | None) -> str:
    text = row.fields.what_happened.value or first_text or f"Происшествие № {row.id}"
    return text if len(text) <= 90 else text[:89] + "…"


def _summary(conn: sqlite3.Connection, row: ai_repo.IncidentRow) -> IncidentSummary:
    return IncidentSummary(
        id=row.id,
        version=row.version,
        status=row.status,
        processing=row.processing,
        title=_title(row, ai_repo.first_user_text(conn, row.id)),
        site_id=row.fields.site_id.value,
        cargo_name=row.fields.cargo_name.value,
        missing_count=len(missing_fields(row.fields)) if row.status == "needs_clarification" else 0,
        request_id=row.request_id,
        last_error=row.last_error,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _detail(settings: Settings, conn: sqlite3.Connection, row: ai_repo.IncidentRow) -> IncidentDetail:
    now = clock_service.read_clock(conn, settings.scenario_clock)
    request = requests_repo.get(conn, row.request_id) if row.request_id else None
    return IncidentDetail(
        **_summary(conn, row).model_dump(),
        fields=row.fields,
        missing=missing_fields(row.fields) if row.status == "needs_clarification" else [],
        part_suggestions=row.part_suggestions,
        questions=row.questions if row.status == "needs_clarification" else [],
        messages=ai_repo.list_messages(conn, row.id),
        request=queue.to_row(request, now) if request else None,
        model=row.model,
        clock=clock_service.to_model(now),
        provider=deepseek_client.provider_info(settings),
    )


def _load(settings: Settings, incident_id: int) -> IncidentDetail:
    with connection(settings.db_path) as conn:
        row = ai_repo.get_incident(conn, incident_id)
        if row is None:
            raise not_found(f"Происшествие № {incident_id} не найдено")
        return _detail(settings, conn, row)


# ---------------------------------------------------------------------------
# Операции
# ---------------------------------------------------------------------------


def list_incidents(settings: Settings, status: IncidentStatus | None = None) -> IncidentList:
    with connection(settings.db_path) as conn:
        return IncidentList(items=[_summary(conn, r) for r in ai_repo.list_incidents(conn, status)])


def get_incident(settings: Settings, incident_id: int) -> IncidentDetail:
    return _load(settings, incident_id)


def _existing_by_operation(conn: sqlite3.Connection, operation_id: str, text: str, incident_id: int | None) -> int | None:
    found = ai_repo.message_by_operation(conn, operation_id)
    if found is None:
        return None
    if found["text"] != text or (incident_id is not None and found["incident_id"] != incident_id):
        raise conflict_at(
            "idempotency_conflict",
            "operation_id",
            "Этот ключ операции уже использован для другого сообщения. Обновите страницу и отправьте снова",
        )
    return int(found["incident_id"])


def create(settings: Settings, body: IncidentCreate) -> tuple[IncidentDetail, bool]:
    """Создать происшествие с первым сообщением. ``(detail, created)``; повтор ключа — ``created = False``."""
    text = body.message.strip()
    if not text:
        raise validation_error([ErrorField(path="message", message="Напишите, что произошло")])
    try:
        with immediate(settings.db_path) as conn:
            existing = _existing_by_operation(conn, body.operation_id, text, None)
            if existing is not None:
                return _detail(settings, conn, ai_repo.get_incident(conn, existing)), False  # type: ignore[arg-type]
            wall = clock_service.wall_now()
            incident_id = ai_repo.insert_incident(conn, empty_fields(), wall)
            ai_repo.insert_message(conn, incident_id, "user", text, wall, body.operation_id)
            row = ai_repo.get_incident(conn, incident_id)
            assert row is not None
            return _detail(settings, conn, row), True
    except sqlite3.IntegrityError:
        with connection(settings.db_path) as conn:
            existing = _existing_by_operation(conn, body.operation_id, text, None)
        if existing is None:
            raise
        return _load(settings, existing), False


def add_message(settings: Settings, incident_id: int, body: IncidentMessageCreate) -> tuple[IncidentDetail, bool]:
    text = body.message.strip()
    if not text:
        raise validation_error([ErrorField(path="message", message="Сообщение пустое")])
    with immediate(settings.db_path) as conn:
        row = ai_repo.get_incident(conn, incident_id)
        if row is None:
            raise not_found(f"Происшествие № {incident_id} не найдено")
        if _existing_by_operation(conn, body.operation_id, text, incident_id) is not None:
            return _detail(settings, conn, row), False
        wall = clock_service.wall_now()
        ai_repo.insert_message(conn, incident_id, "user", text, wall, body.operation_id)
        ai_repo.update_incident(conn, incident_id, row.version, wall, processing="pending")
        updated = ai_repo.get_incident(conn, incident_id)
        assert updated is not None
        return _detail(settings, conn, updated), True


SYSTEM_PROMPT = """Ты — помощник логиста в демонстрационном приложении Pilot (доставка грузов на месторождение).
Сотрудник описывает происшествие. Извлеки из ВСЕЙ истории диалога сведения для заявки на доставку и задай короткие
вопросы о недостающем.

Правила:
- не выдумывай вес, срок, количество, пункт отправления, наличие груза на складе, стоимость простоя;
- для каждого поля верни value, evidence — ДОСЛОВНУЮ цитату из сообщений пользователя, на которой основано значение,
  и stated — true, если пользователь сказал это прямо, false — если это твоё предположение;
- если деталь не названа, предложи варианты в part_suggestions как предположения и попроси уточнить; не утверждай,
  что деталь точно устранит поломку или есть на складе;
- точки — только id из списка points; если место не названо — value: null;
- время: is_now — «сейчас/уже готов»; time — "HH:MM"; date — "YYYY-MM-DD" только если пользователь назвал день
  («сегодня», «завтра», «5 декабря»), считая от часов сценария clock; иначе date: null;
- priority: emergency — авария/остановка, urgent — срочно, routine — плановая; stated: true только если
  пользователь прямо сказал об аварии, срочности или плановом характере;
- cargo_kind: part — деталь, consumable — расходники, sample — пробы, other — другое;
- causes_downtime: true, если пользователь сказал, что производство/скважина/оборудование простаивает;
- return_cargo — что можно забрать обратно, словами пользователя;
- reply — 1–2 предложения пользователю по-русски; questions — не больше 3 коротких вопросов о недостающем.

Ответь ТОЛЬКО одним объектом json без пояснений вокруг:
{"fields": {"what_happened": {"value": "...", "evidence": "...", "stated": true},
  "site_id": {...}, "origin_id": {...}, "cargo_name": {...}, "cargo_kind": {...}, "units": {...},
  "weight_kg": {...}, "divisible": {...},
  "ready": {"is_now": false, "date": null, "time": null, "evidence": null, "stated": true},
  "deadline": {"is_now": false, "date": null, "time": "14:00", "evidence": "до 14:00", "stated": true},
  "priority": {...}, "causes_downtime": {...}, "downtime_rate_rub_per_min": {...}, "return_cargo": {...}},
 "part_suggestions": [], "questions": [], "reply": "..."}"""


def _prompt(reference: Reference, row: ai_repo.IncidentRow, messages: list[Any], clock: datetime) -> list[dict[str, str]]:
    context = {
        "clock": clock.isoformat(),
        "points": [{"id": p.id, "name": p.name, "role": p.role} for p in reference.points],
        "confirmed_by_human": {
            name: getattr(row.fields, name).model_dump(mode="json")["value"]
            for name in LABELS
            if getattr(row.fields, name).source == "human_confirmed"
        },
        "dialog": [{"role": m.role, "text": m.text} for m in messages if m.role in ("user", "assistant")],
    }
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(context, ensure_ascii=False)},
    ]


def _record_failure(settings: Settings, incident_id: int, target: int, error: AiCallError) -> None:
    with immediate(settings.db_path) as conn:
        row = ai_repo.get_incident(conn, incident_id)
        if row is None:
            return
        if row.processing == "done" and (row.processed_upto_message_id or 0) >= target:
            return  # параллельная обработка уже успешно разобрала эти сообщения
        ai_repo.update_incident(conn, incident_id, row.version, clock_service.wall_now(), processing="failed", last_error=error)


def process(
    settings: Settings,
    reference: Reference,
    incident_id: int,
    *,
    transport: httpx.BaseTransport | None = None,
    force: bool = False,
) -> IncidentDetail:
    """Разобрать историю моделью. Уже разобранная — без нового запроса (если не ``force``)."""
    with connection(settings.db_path) as conn:
        row = ai_repo.get_incident(conn, incident_id)
        if row is None:
            raise not_found(f"Происшествие № {incident_id} не найдено")
        target = ai_repo.last_user_message_id(conn, incident_id)
        messages = ai_repo.list_messages(conn, incident_id)
        clock = clock_service.read_clock(conn, settings.scenario_clock)
    if target is None:
        return _load(settings, incident_id)
    if not force and row.processing == "done" and (row.processed_upto_message_id or 0) >= target:
        return _load(settings, incident_id)

    try:
        reply = deepseek_client.chat_json(settings, _prompt(reference, row, messages, clock), transport=transport)
        extraction = parse_extraction(reply.data)
    except DeepSeekError as exc:
        _record_failure(settings, incident_id, target, exc.to_model())
        return _load(settings, incident_id)

    user_texts = [m.text for m in messages if m.role == "user"]
    with immediate(settings.db_path) as conn:
        row = ai_repo.get_incident(conn, incident_id)
        assert row is not None
        already = row.processing == "done" and (row.processed_upto_message_id or 0) >= target
        if not already:
            fields = merge(row.fields, extraction["fields"], reference, user_texts, clock)
            missing = missing_fields(fields)
            wall = clock_service.wall_now()
            text = extraction["reply"] or ("Сведений достаточно." if not missing else "Нужно уточнить несколько сведений.")
            if row.status == "needs_clarification" and missing and extraction["questions"]:
                text += "\n" + "\n".join(f"— {q}" for q in extraction["questions"])
            ai_repo.insert_message(conn, incident_id, "assistant", text, wall)
            ai_repo.update_incident(
                conn,
                incident_id,
                row.version,
                wall,
                fields=fields,
                part_suggestions=extraction["part_suggestions"],
                questions=extraction["questions"],
                processing="done",
                last_error=None,
                processed_upto_message_id=target,
                model=reply.model,
            )
            if row.status == "needs_clarification":
                _try_convert(conn, incident_id, clock)
        updated = ai_repo.get_incident(conn, incident_id)
        assert updated is not None
        return _detail(settings, conn, updated)


_PATCH_CLASSES: dict[str, Any] = {
    "what_happened": IncidentTextField,
    "site_id": IncidentPointField,
    "origin_id": IncidentPointField,
    "cargo_name": IncidentTextField,
    "cargo_kind": IncidentCargoKindField,
    "units": IncidentIntField,
    "weight_kg": IncidentNumberField,
    "divisible": IncidentBoolField,
    "ready_at": IncidentTimeField,
    "deadline_at": IncidentTimeField,
    "priority": IncidentPriorityField,
    "causes_downtime": IncidentBoolField,
    "downtime_rate_rub_per_min": IncidentNumberField,
    "return_cargo": IncidentTextField,
}


def update_fields(settings: Settings, reference: Reference, incident_id: int, body: IncidentFieldsUpdate) -> IncidentDetail:
    """Исправления человека: источник «подтверждено человеком». Если сведений достаточно — создаётся заявка."""
    patch = body.fields.model_dump(exclude_unset=True)
    errors = [
        ErrorField(path=f"fields.{k}", message=f"Неизвестная точка: {patch[k]}")
        for k in _POINT_FIELDS
        if patch.get(k) is not None and point_by_id(reference, patch[k]) is None
    ]
    if errors:
        raise validation_error(errors)
    with immediate(settings.db_path) as conn:
        row = ai_repo.get_incident(conn, incident_id)
        if row is None:
            raise not_found(f"Происшествие № {incident_id} не найдено")
        if row.version != body.expected_version:
            raise conflict_at(
                "version_conflict",
                "expected_version",
                f"Происшествие № {incident_id} изменилось: актуальная версия {row.version}. Обновите данные",
            )
        if row.status == "converted":
            raise ApiError(
                "request_unavailable",
                f"Заявка № {row.request_id} уже создана — исправляйте её в очереди заявок",
            )
        updates: dict[str, Any] = {}
        for name, value in patch.items():
            cls = _PATCH_CLASSES[name]
            extra = {"assumed_date": False} if cls is IncidentTimeField else {}
            updates[name] = cls(
                value=value,
                source="human_confirmed" if value is not None else None,
                evidence=None,
                note=None,
                **extra,
            )
        fields = derive(row.fields.model_copy(update=updates))
        clock = clock_service.read_clock(conn, settings.scenario_clock)
        ai_repo.update_incident(conn, incident_id, row.version, clock_service.wall_now(), fields=fields)
        _try_convert(conn, incident_id, clock)
        updated = ai_repo.get_incident(conn, incident_id)
        assert updated is not None
        return _detail(settings, conn, updated)
