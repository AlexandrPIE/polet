"""Единый клиент модели DeepSeek (ARCHITECTURE §17.1). Запросы к модели выполняет только backend.

Протокол — OpenAI-совместимый ``POST {DEEPSEEK_BASE_URL}/chat/completions`` (API DeepSeek, по умолчанию
``https://api.deepseek.com``, модель ``deepseek-chat``). Адрес, модель и ограничение времени — из настроек
(``config.py``); другой OpenAI-совместимый провайдер подключается теми же переменными.

Структурированный ответ: при ``DEEPSEEK_RESPONSE_FORMAT=json_object`` в запрос добавляется
``response_format: {"type": "json_object"}`` (JSON-режим OpenAI-совместимых API); при ``none`` — только
инструкция в тексте. В обоих случаях ответ разбирается и проверяется на сервере вызывающим кодом
(``ai_estimate.py``, ``incidents.py``): модели не доверяем ни тип, ни единицы, ни ссылки на записи.

Состояния вызова: нет настроек или ключа (``not_configured``) · сервис недоступен (``unavailable``) · истекло
время (``timeout``) · некорректный ответ (``invalid_response``) · успех (``DeepSeekReply``). Заготовленных ответов нет:
без настроек вызов не выполняется и возвращает понятную причину.

Ключ передаётся только в заголовке ``Authorization`` и никогда не попадает в сообщения об ошибках, логи и ответы
API. Транспорт ``httpx`` подменяется в тестах (``httpx.MockTransport`` или локальный подставной сервер).
"""

from dataclasses import dataclass
from datetime import UTC, datetime
import json
import logging
import re
import time
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.config import SCENARIO_TZ, Settings
from app.domain.models import AiCallError, AiCallStatus, AiProviderInfo

log = logging.getLogger("polet.deepseek")

USER_AGENT = "pilot-demo"
_FENCE = re.compile(r"^\s*```(?:json)?\s*(.*?)\s*```\s*$", re.DOTALL)


class DeepSeekError(Exception):
    """Вызов модели не дал пригодного результата. ``message`` — по-русски, без ключа и тела запроса."""

    def __init__(self, status: AiCallStatus, message: str):
        super().__init__(message)
        self.status: AiCallStatus = status
        self.message = message

    def to_model(self) -> AiCallError:
        return AiCallError(status=self.status, message=self.message, at=datetime.now(UTC).astimezone(SCENARIO_TZ))


@dataclass(frozen=True)
class DeepSeekReply:
    data: dict[str, Any]
    model: str
    elapsed_s: float


def missing_settings(settings: Settings) -> list[str]:
    missing = []
    if not settings.deepseek_base_url:
        missing.append("DEEPSEEK_BASE_URL")
    if not settings.deepseek_api_key:
        missing.append("DEEPSEEK_API_KEY")
    if not settings.deepseek_model:
        missing.append("DEEPSEEK_MODEL")
    return missing


def provider_host(settings: Settings) -> str | None:
    if not settings.deepseek_base_url:
        return None
    try:
        return urlsplit(settings.deepseek_base_url).hostname or settings.deepseek_base_url
    except ValueError:
        return None


def provider_info(settings: Settings) -> AiProviderInfo:
    missing = missing_settings(settings)
    host = provider_host(settings)
    if missing:
        note = f"Модель не настроена: не заданы {', '.join(missing)}. Обычный расчёт и очередь работают без неё."
    else:
        note = f"Данные запроса отправляются API-провайдеру модели ({host})."
    return AiProviderInfo(
        configured=not missing,
        missing=missing,
        model=settings.deepseek_model,
        provider_host=host,
        timeout_s=settings.deepseek_timeout_s,
        response_format=settings.deepseek_response_format,
        note=note,
    )


def _redact(text: str, settings: Settings) -> str:
    """Убрать ключ из текста (на случай, если провайдер его отразил) и укоротить."""
    if settings.deepseek_api_key:
        text = text.replace(settings.deepseek_api_key, "***")
    text = " ".join(text.split())
    return text[:200]


def _provider_detail(response: httpx.Response, settings: Settings) -> str:
    try:
        body = response.json()
    except ValueError:
        return ""
    err = body.get("error") if isinstance(body, dict) else None
    message = err.get("message") if isinstance(err, dict) else (body.get("message") if isinstance(body, dict) else None)
    return _redact(str(message), settings) if message else ""


def _status_error(response: httpx.Response, settings: Settings) -> DeepSeekError:
    code = response.status_code
    detail = _provider_detail(response, settings)
    suffix = f": {detail}" if detail else ""
    if code in (401, 403):
        return DeepSeekError("unavailable", f"Провайдер модели отклонил ключ доступа (HTTP {code}). Проверьте DEEPSEEK_API_KEY")
    if code == 402:
        return DeepSeekError("unavailable", "На счёте DeepSeek недостаточно средств (HTTP 402). Пополните баланс на platform.deepseek.com")
    if code == 404:
        return DeepSeekError(
            "unavailable", f"Провайдер не нашёл адрес или модель (HTTP 404). Проверьте DEEPSEEK_BASE_URL и DEEPSEEK_MODEL{suffix}"
        )
    if code == 429:
        return DeepSeekError("unavailable", f"Провайдер модели ограничил частоту запросов (HTTP 429){suffix}. Повторите позже")
    if code >= 500:
        return DeepSeekError("unavailable", f"Сервис модели недоступен (HTTP {code}). Повторите позже")
    return DeepSeekError("unavailable", f"Провайдер модели отклонил запрос (HTTP {code}){suffix}")


def parse_json_content(content: str) -> dict[str, Any]:
    """Текст ответа модели → объект JSON. Допускает обёртку ```json … ```; всё остальное — ``invalid_response``."""
    text = content.strip()
    fenced = _FENCE.match(text)
    if fenced:
        text = fenced.group(1)
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise DeepSeekError("invalid_response", "Модель вернула ответ не в формате JSON") from exc
    if not isinstance(data, dict):
        raise DeepSeekError("invalid_response", "Модель вернула JSON, но не объект")
    return data


def chat_json(
    settings: Settings,
    messages: list[dict[str, str]],
    *,
    transport: httpx.BaseTransport | None = None,
    temperature: float = 0.1,
    max_tokens: int = 1500,
) -> DeepSeekReply:
    """Один запрос к модели с ожиданием JSON-объекта в ответе. Бросает ``DeepSeekError``."""
    missing = missing_settings(settings)
    if missing:
        raise DeepSeekError("not_configured", f"Модель DeepSeek не настроена: не заданы {', '.join(missing)}")
    assert settings.deepseek_base_url and settings.deepseek_api_key and settings.deepseek_model
    url = settings.deepseek_base_url.rstrip("/") + "/chat/completions"
    body: dict[str, Any] = {
        "model": settings.deepseek_model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if settings.deepseek_response_format == "json_object":
        body["response_format"] = {"type": "json_object"}
    headers = {
        "Authorization": f"Bearer {settings.deepseek_api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }
    started = time.monotonic()
    try:
        with httpx.Client(transport=transport, timeout=settings.deepseek_timeout_s) as client:
            response = client.post(url, json=body, headers=headers)
    except httpx.TimeoutException as exc:
        log.warning("DeepSeek: истекло время ответа (%.0f с)", settings.deepseek_timeout_s)
        raise DeepSeekError(
            "timeout", f"Модель не ответила за {settings.deepseek_timeout_s:g} с. Повторите или увеличьте DEEPSEEK_TIMEOUT_S"
        ) from exc
    except httpx.HTTPError as exc:
        log.warning("DeepSeek: сервис недоступен (%s)", type(exc).__name__)
        raise DeepSeekError("unavailable", "Сервис модели недоступен: нет соединения с провайдером") from exc
    elapsed = time.monotonic() - started
    if response.status_code >= 400:
        log.warning("DeepSeek: HTTP %s за %.1f с", response.status_code, elapsed)
        raise _status_error(response, settings)
    try:
        payload = response.json()
    except ValueError as exc:
        raise DeepSeekError("invalid_response", "Провайдер вернул ответ не в формате JSON") from exc
    try:
        choice = payload["choices"][0]
        content = choice["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise DeepSeekError("invalid_response", "В ответе провайдера нет текста модели (choices[0].message.content)") from exc
    if not isinstance(content, str) or not content.strip():
        raise DeepSeekError("invalid_response", "Модель вернула пустой ответ")
    if isinstance(choice, dict) and choice.get("finish_reason") == "length":
        raise DeepSeekError("invalid_response", "Ответ модели обрезан по длине — JSON неполный")
    data = parse_json_content(content)
    model = payload.get("model") if isinstance(payload.get("model"), str) else settings.deepseek_model
    log.info("DeepSeek: ответ %s за %.1f с", model, elapsed)
    return DeepSeekReply(data=data, model=str(model), elapsed_s=elapsed)
