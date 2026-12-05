"""Единый формат ошибок API (ARCHITECTURE §12).

``{"error": {"code": ..., "message": ..., "fields": [{"path": "forward.weight_kg", "message": ...}]}}``

Все сообщения — по-русски. Ошибки Pydantic переводятся в ``fields`` с путями через точку
(без префикса ``body``/``query``/``path``).
"""

from collections.abc import Sequence
import logging
from typing import Any, Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.domain.models import ErrorBody, ErrorCode, ErrorField, ErrorResponse

log = logging.getLogger("polet.api")

STATUS_BY_CODE: dict[ErrorCode, int] = {
    "validation_error": 422,
    "not_found": 404,
    "conflict": 409,
    "upstream_unavailable": 502,
    "not_implemented": 501,
    "internal": 500,
    "version_conflict": 409,
    "request_unavailable": 409,
    "stale_preview": 409,
    "idempotency_conflict": 409,
    "lateness_not_accepted": 409,
    "plan_not_confirmable": 409,
    "plan_already_started": 409,
}

DomainConflictCode = Literal[
    "conflict",
    "version_conflict",
    "request_unavailable",
    "stale_preview",
    "idempotency_conflict",
    "lateness_not_accepted",
    "plan_not_confirmable",
    "plan_already_started",
]
"""Коды конфликтов (HTTP 409), которые различает интерфейс (ARCHITECTURE §12, §15.6)."""

VALIDATION_MESSAGE = "Проверьте параметры заявки"


class ApiError(Exception):
    """Ошибка, которую обработчик превращает в ответ единого формата."""

    def __init__(self, code: ErrorCode, message: str, fields: Sequence[ErrorField] = (), status_code: int | None = None):
        super().__init__(message)
        self.code: ErrorCode = code
        self.message = message
        self.fields = list(fields)
        self.status_code = status_code or STATUS_BY_CODE[code]


def not_found(message: str = "Не найдено") -> ApiError:
    return ApiError("not_found", message)


def conflict(message: str, code: DomainConflictCode = "conflict", fields: Sequence[ErrorField] = ()) -> ApiError:
    """409 с общим кодом ``conflict`` или кодом заявок и планов (``version_conflict``, ``request_unavailable``…).

    ``fields`` — к какому полю запроса относится конфликт, например ``expected_version`` или ``return_choice``.
    """
    return ApiError(code, message, fields)


def conflict_at(code: DomainConflictCode, path: str, message: str, summary: str | None = None) -> ApiError:
    """409 с одним полем: ``fields = [{path, message}]``; общий текст — ``summary`` или тот же ``message``."""
    return ApiError(code, summary or message, [ErrorField(path=path, message=message)])


def validation_error(fields: Sequence[ErrorField], message: str = VALIDATION_MESSAGE) -> ApiError:
    return ApiError("validation_error", message, fields)


def field_error(path: str, message: str, summary: str = VALIDATION_MESSAGE) -> ApiError:
    return validation_error([ErrorField(path=path, message=message)], summary)


def upstream_unavailable(message: str) -> ApiError:
    return ApiError("upstream_unavailable", message)


def not_implemented(task: str) -> ApiError:
    return ApiError("not_implemented", f"Операция ещё не реализована (задача {task})")


# ---------------------------------------------------------------------------
# Перевод ошибок Pydantic
# ---------------------------------------------------------------------------

_FIELD_MESSAGES: dict[tuple[str, str], str] = {
    ("weight_kg", "greater_than"): "Вес должен быть больше нуля",
    ("weight_kg", "missing"): "Укажите вес",
    ("units", "greater_than_equal"): "Количество — целое число не меньше 1",
    ("units", "int_type"): "Количество должно быть целым числом",
    ("units", "int_from_float"): "Количество должно быть целым числом",
    ("units", "int_parsing"): "Количество должно быть целым числом",
    ("units", "missing"): "Укажите количество",
    ("deadline_h", "greater_than"): "Срок должен быть больше нуля",
    ("deadline_h", "missing"): "Укажите срок",
    ("downtime_rate_rub_per_min", "greater_than_equal"): "Ставка простоя не может быть отрицательной",
    ("ready_after_min", "greater_than_equal"): "Время готовности не может быть отрицательным",
    ("downtime_rate_rub_per_min", "missing"): "Укажите ставку простоя (null — ставка неизвестна)",
    ("expected_version", "missing"): "Укажите ожидаемую версию записи",
    ("name", "string_too_short"): "Укажите название",
    ("speed_kmh", "greater_than"): "Скорость должна быть больше нуля",
    ("fixed_rub", "greater_than_equal"): "Тариф не может быть отрицательным",
    ("per_km_rub", "greater_than_equal"): "Тариф не может быть отрицательным",
    ("per_hour_rub", "greater_than_equal"): "Тариф не может быть отрицательным",
}


def _generic_message(err: dict[str, Any]) -> str:
    kind: str = err.get("type", "")
    ctx: dict[str, Any] = err.get("ctx") or {}
    match kind:
        case "missing":
            return "Обязательное поле"
        case "greater_than":
            return f"Значение должно быть больше {ctx.get('gt')}"
        case "greater_than_equal":
            return f"Значение должно быть не меньше {ctx.get('ge')}"
        case "less_than":
            return f"Значение должно быть меньше {ctx.get('lt')}"
        case "less_than_equal":
            return f"Значение должно быть не больше {ctx.get('le')}"
        case "int_type" | "int_parsing" | "int_from_float":
            return "Нужно целое число"
        case "float_type" | "float_parsing":
            return "Нужно число"
        case "finite_number":
            return "Нужно конечное число"
        case "bool_type" | "bool_parsing":
            return "Нужно значение «да» или «нет»"
        case "string_type":
            return "Нужна строка"
        case "string_too_short":
            return "Поле не должно быть пустым" if ctx.get("min_length") == 1 else f"Не короче {ctx.get('min_length')} символов"
        case "string_too_long":
            return f"Не длиннее {ctx.get('max_length')} символов"
        case "literal_error" | "enum":
            return f"Недопустимое значение; допустимо: {ctx.get('expected')}"
        case "extra_forbidden":
            return "Неизвестное поле"
        case "model_type" | "model_attributes_type" | "dict_type":
            return "Нужен объект"
        case "list_type" | "tuple_type":
            return "Нужен список"
        case "too_short":
            return f"Нужно не меньше {ctx.get('min_length')} элементов"
        case "too_long":
            return f"Нужно не больше {ctx.get('max_length')} элементов"
        case "json_invalid":
            return "Некорректный JSON"
        case "date_type" | "date_parsing" | "date_from_datetime_parsing":
            return "Нужна дата"
        case "datetime_type" | "datetime_parsing" | "datetime_from_date_parsing":
            return "Нужны дата и время в формате ISO 8601 со смещением, например 2026-12-05T09:00:00+09:00"
        case "timezone_aware":
            return "Укажите время со смещением часового пояса, например 2026-12-05T09:00:00+09:00"
        case "union_tag_invalid" | "union_tag_not_found":
            return f"Недопустимый вариант; допустимо: {ctx.get('expected_tags')}"
        case "value_error" | "assertion_error":
            msg = str(err.get("msg", ""))
            for prefix in ("Value error, ", "Assertion failed, "):
                if msg.startswith(prefix):
                    return msg[len(prefix):]
            return msg or "Некорректное значение"
        case _:
            return "Некорректное значение"


def _path(loc: Sequence[Any], strip_source: bool) -> str:
    parts = list(loc)
    if strip_source and parts and parts[0] in ("body", "query", "path", "header", "cookie"):
        parts = parts[1:]
    return ".".join(str(p) for p in parts)


def pydantic_errors_to_fields(errors: Sequence[Any], strip_source: bool = True) -> list[ErrorField]:
    """Ошибки Pydantic/FastAPI → список полей с русскими сообщениями."""
    fields: list[ErrorField] = []
    for err in errors:
        loc = err.get("loc", ())
        path = _path(loc, strip_source)
        last = next((str(p) for p in reversed(loc) if isinstance(p, str)), "")
        message = _FIELD_MESSAGES.get((last, err.get("type", ""))) or _generic_message(err)
        if path == "" and err.get("type") == "missing":
            message = "Нет тела запроса"
        fields.append(ErrorField(path=path, message=message))
    return fields


def validation_error_from_pydantic(exc: ValidationError, prefix: str = "") -> ApiError:
    """Для сервисов: ошибка проверки модели (например, черновика как ``CalcInputs``) → 422."""
    fields = pydantic_errors_to_fields(exc.errors(), strip_source=False)
    if prefix:
        fields = [ErrorField(path=f"{prefix}.{f.path}" if f.path else prefix, message=f.message) for f in fields]
    return validation_error(fields)


# ---------------------------------------------------------------------------
# Обработчики
# ---------------------------------------------------------------------------


def error_response(code: ErrorCode, message: str, fields: Sequence[ErrorField] = (), status_code: int | None = None) -> JSONResponse:
    body = ErrorResponse(error=ErrorBody(code=code, message=message, fields=list(fields)))
    return JSONResponse(status_code=status_code or STATUS_BY_CODE[code], content=body.model_dump(mode="json"))


async def _api_error_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ApiError)
    return error_response(exc.code, exc.message, exc.fields, exc.status_code)


async def _request_validation_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    return error_response("validation_error", VALIDATION_MESSAGE, pydantic_errors_to_fields(exc.errors()))


_HTTP_DEFAULTS: dict[int, tuple[ErrorCode, str]] = {
    404: ("not_found", "Не найдено"),
    405: ("validation_error", "Метод не поддерживается"),
    409: ("conflict", "Конфликт"),
    422: ("validation_error", VALIDATION_MESSAGE),
    501: ("not_implemented", "Операция ещё не реализована"),
    502: ("upstream_unavailable", "Внешний сервис недоступен"),
}


async def _http_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)
    code, default_message = _HTTP_DEFAULTS.get(
        exc.status_code, ("internal", "Внутренняя ошибка") if exc.status_code >= 500 else ("validation_error", "Некорректный запрос")
    )
    # Стандартные тексты Starlette («Not Found») заменяем русскими; русский detail оставляем.
    message = exc.detail if isinstance(exc.detail, str) and not exc.detail.isascii() else default_message
    return error_response(code, message, status_code=exc.status_code)


async def _unhandled_handler(_: Request, exc: Exception) -> JSONResponse:
    log.exception("Необработанная ошибка", exc_info=exc)
    return error_response("internal", "Внутренняя ошибка сервера")


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, _api_error_handler)
    app.add_exception_handler(RequestValidationError, _request_validation_handler)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(Exception, _unhandled_handler)


# ---------------------------------------------------------------------------
# Описание ошибок в OpenAPI
# ---------------------------------------------------------------------------

_DESCRIPTIONS: dict[int, str] = {
    404: "Не найдено (`not_found`)",
    409: (
        "Конфликт (`conflict`; для заявок и планов — `version_conflict`, `request_unavailable`, `stale_preview`, "
        "`idempotency_conflict`, `lateness_not_accepted`, `plan_not_confirmable`, `plan_already_started`)"
    ),
    422: "Ошибка проверки (`validation_error`), пути полей в `fields`",
    500: "Внутренняя ошибка (`internal`)",
    501: "Ещё не реализовано (`not_implemented`)",
    502: "Внешний сервис недоступен (`upstream_unavailable`)",
}


def error_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """``responses=`` для объявления маршрута: ошибки в едином формате ``ErrorResponse``."""
    return {s: {"model": ErrorResponse, "description": _DESCRIPTIONS[s]} for s in (*statuses, 500)}
