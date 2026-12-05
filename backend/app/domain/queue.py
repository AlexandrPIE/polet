"""Очередь заявок (ARCHITECTURE §15.3): порядок, фильтры, отметка срока, допустимые переходы состояний.

Чистые функции, без ввода-вывода. Сортировка никого не назначает.
"""

from collections.abc import Collection, Iterable, Sequence
from datetime import datetime

from app.domain.models import Request, RequestPriority, RequestRow, RequestState

STATE_ORDER: dict[RequestState, int] = {"open": 0, "assigned": 1, "in_transit": 2, "delivered": 3, "cancelled": 4}
"""Открытые, назначенные, в пути, доставленные, отменённые."""

PRIORITY_ORDER: dict[RequestPriority, int] = {"emergency": 0, "urgent": 1, "routine": 2}
"""Аварийные, срочные, плановые."""

DEFAULT_STATES: tuple[RequestState, ...] = ("open",)
"""Состояния, показанные без фильтра."""

TRANSITIONS: dict[RequestState, frozenset[RequestState]] = {
    "open": frozenset({"assigned", "cancelled"}),
    "assigned": frozenset({"open", "in_transit"}),  # assigned → open: отмена неначатого плана
    "in_transit": frozenset({"delivered"}),
    "delivered": frozenset(),
    "cancelled": frozenset(),
}
"""Жизненный цикл: open → assigned → in_transit → delivered; open → cancelled; assigned → open.
Переходы assigned → in_transit → delivered делает только симуляция плана (§15.7)."""

_NO_DEADLINE_MARK: frozenset[RequestState] = frozenset({"in_transit", "delivered", "cancelled"})


def sort_key(request: Request) -> tuple[int, int, datetime, datetime, int]:
    """Ключ порядка очереди: состояние, приоритет, ближайший срок, более раннее создание, id."""
    return (
        STATE_ORDER[request.state],
        PRIORITY_ORDER[request.priority],
        request.deadline_at,
        request.created_at,
        request.id,
    )


def sort_requests[R: Request](requests: Iterable[R]) -> list[R]:
    return sorted(requests, key=sort_key)


def deadline_delta_s(request: Request, now_at: datetime) -> float | None:
    """Срок − часы сценария в секундах; < 0 — просрочена. ``None`` для «В пути», «Доставлена», «Отменена»."""
    if request.state in _NO_DEADLINE_MARK:
        return None
    return (request.deadline_at - now_at).total_seconds()


def to_row(request: Request, now_at: datetime) -> RequestRow:
    return RequestRow(**dict(request), deadline_delta_s=deadline_delta_s(request, now_at))


def can_transition(current: RequestState, target: RequestState) -> bool:
    return target in TRANSITIONS[current]


def is_editable(request: Request) -> bool:
    """Изменять и отменять можно только открытую заявку."""
    return request.state == "open"


def involves_point(request: Request, point_id: str) -> bool:
    return point_id in (request.origin_id, request.destination_id)


def matches(
    request: Request,
    *,
    point_id: str | None = None,
    states: Collection[RequestState] = DEFAULT_STATES,
    priorities: Collection[RequestPriority] | None = None,
) -> bool:
    """Фильтр очереди: точка (отправитель или получатель), состояния, приоритеты (``None`` — все)."""
    if point_id is not None and not involves_point(request, point_id):
        return False
    if request.state not in states:
        return False
    return priorities is None or request.priority in priorities


def open_count_by_point(requests: Iterable[Request], point_ids: Sequence[str]) -> dict[str, int]:
    """Число открытых заявок среди ``requests``, связанных с каждой точкой; есть все ``point_ids``."""
    counts = dict.fromkeys(point_ids, 0)
    for r in requests:
        if r.state != "open":
            continue
        for pid in {r.origin_id, r.destination_id}:
            counts[pid] = counts.get(pid, 0) + 1
    return counts


def build_queue(
    requests: Iterable[Request],
    now_at: datetime,
    point_ids: Sequence[str],
    *,
    point_id: str | None = None,
    states: Collection[RequestState] | None = None,
    priorities: Collection[RequestPriority] | None = None,
) -> tuple[list[RequestRow], dict[str, int]]:
    """Отфильтрованные и упорядоченные строки очереди и счётчики открытых заявок по показанным строкам.

    ``states`` пусто или ``None`` — только открытые; ``priorities`` пусто или ``None`` — все.
    """
    shown = [
        r
        for r in requests
        if matches(r, point_id=point_id, states=states or DEFAULT_STATES, priorities=priorities or None)
    ]
    ordered = sort_requests(shown)
    return [to_row(r, now_at) for r in ordered], open_count_by_point(ordered, point_ids)
