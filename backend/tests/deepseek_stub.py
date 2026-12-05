"""Подставной провайдер модели для тестов — граница клиента DeepSeek.

- ``FakeDeepSeek`` — ``httpx.MockTransport``: отдаёт заданные ответы и запоминает запросы (тело, заголовки).
- ``StubServer`` — настоящий HTTP-сервер на 127.0.0.1 с OpenAI-совместимым ``/chat/completions``: проверяет, что
  клиент работает по сети (адрес, заголовки, тайм-аут), а не только с подменённым транспортом.

Ответы задаёт тест; в приложении подставных ответов нет.
"""

from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import time
from typing import Any

import httpx

Responder = Callable[[dict[str, Any]], dict[str, Any] | httpx.Response]


def completion(content: dict[str, Any] | str, model: str = "deepseek-test") -> dict[str, Any]:
    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    return {
        "id": "chatcmpl-test",
        "object": "chat.completion",
        "model": model,
        "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}],
    }


class FakeDeepSeek:
    def __init__(self, responder: Responder | dict[str, Any] | str):
        self.responder = responder
        self.requests: list[dict[str, Any]] = []
        self.headers: list[httpx.Headers] = []
        self.lock = threading.Lock()

    def _handle(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        with self.lock:
            self.requests.append(body)
            self.headers.append(request.headers)
        if callable(self.responder):
            out = self.responder(body)
        else:
            out = completion(self.responder)
        if isinstance(out, httpx.Response):
            return out
        return httpx.Response(200, json=out)

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def context(self, index: int = -1) -> dict[str, Any]:
        """Контекст (JSON) из последнего сообщения пользователя в запросе."""
        return json.loads(self.requests[index]["messages"][-1]["content"])


class StubServer:
    """OpenAI-совместимый сервер на свободном порту. ``delay_s`` — задержка ответа (проверка тайм-аута)."""

    def __init__(self, content: dict[str, Any] | str, status: int = 200, delay_s: float = 0.0):
        outer = self
        self.received: list[dict[str, Any]] = []
        self.auth: list[str | None] = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                outer.received.append(json.loads(self.rfile.read(length)))
                outer.auth.append(self.headers.get("Authorization"))
                if delay_s:
                    time.sleep(delay_s)
                payload = completion(content) if status == 200 else {"error": {"message": "stub error"}}
                data = json.dumps(payload, ensure_ascii=False).encode()
                try:
                    self.send_response(status if self.path.endswith("/chat/completions") else 404)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def __enter__(self) -> "StubServer":
        self.thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self.server.shutdown()
        self.server.server_close()
