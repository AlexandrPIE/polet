"""Сброс демо-данных (ARCHITECTURE §15.11, P1).

``POST /demo/reset`` в одной транзакции ``BEGIN IMMEDIATE``:

1. удаляет симуляции планов с журналами, планы (связи «план — заявка» — каскадно), все заявки и сообщения о
   происшествии с их чатами (§17.5);
2. сбрасывает счётчики номеров заявок, планов и происшествий: сиды снова 101–104, следующая заявка — № 105, следующий план — № 1;
3. переставляет дату часов сценария на текущую (09:00 по местному времени сценария; ``SCENARIO_CLOCK``, если задан,
   по-прежнему переопределяет её при чтении);
4. заново создаёт заявки 101–104 от новых часов;
5. после транзакции заново создаёт демо-архив рейсов аналитики от новых часов (§16.1).

Расчёты, их сценарии и симуляции, оценки DeepSeek не трогает. Ответ — очередь по умолчанию (открытые заявки).
"""

from datetime import date

from app.config import Settings
from app.data.reference import load_request_seeds
from app.domain import queue
from app.domain.models import Reference, RequestQueue
from app.services import analytics as analytics_service
from app.services import clock as clock_service
from app.services import requests as requests_service
from app.storage import plans_repo, requests_repo


def reset_demo(settings: Settings, reference: Reference, today: date | None = None) -> RequestQueue:
    seeds = load_request_seeds(reference)
    with plans_repo.immediate(settings.db_path) as conn:
        conn.execute(
            "DELETE FROM sim_events WHERE simulation_id IN (SELECT id FROM simulations WHERE plan_id IS NOT NULL)"
        )
        conn.execute("DELETE FROM simulations WHERE plan_id IS NOT NULL")
        conn.execute("DELETE FROM plan_requests")
        conn.execute("DELETE FROM plans")
        requests_repo.delete_all(conn)
        has_sequence = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'"
        ).fetchone()
        if has_sequence:
            conn.execute("DELETE FROM sqlite_sequence WHERE name IN ('requests', 'plans', 'incidents', 'incident_messages')")
        now = clock_service.reset_clock(conn, settings.scenario_clock, today)
        requests_service.insert_seeds(conn, seeds, now)
        requests = requests_repo.list_all(conn)
    analytics_service.reseed_archive(settings, reference)
    items, counts = queue.build_queue(requests, now, [p.id for p in reference.points])
    return RequestQueue(clock=clock_service.to_model(now), items=items, open_count_by_point=counts)
