"""Фабрика приложения FastAPI: CORS, обработчики ошибок, маршруты, lifespan."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute

from app import APP_VERSION
from app.api import (
    routes_ai,
    routes_analytics,
    routes_calc,
    routes_incidents,
    routes_orders,
    routes_plans,
    routes_reference,
    routes_requests,
    routes_routes,
    routes_simulations,
)
from app.api.errors import install_error_handlers
from app.config import Settings, load_settings
from app.data.reference import load_reference, load_request_seeds
from app.services import analytics as analytics_service
from app.services import orders as orders_service
from app.services import requests as requests_service
from app.services import routing
from app.services import simulations as simulations_service
from app.storage.db import init_db

API_PREFIX = "/api"


def _operation_id(route: APIRoute) -> str:
    return route.name


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    # Справочники проверяются сразу: с испорченными файлами приложение не создаётся.
    reference = load_reference()
    request_seeds = load_request_seeds(reference)
    demo_order = orders_service.load_demo_order(reference)
    archive_seeds = analytics_service.load_archive_seeds()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Другая версия схемы БД — SchemaVersionError с просьбой удалить файл; сервер не стартует.
        init_db(settings.db_path)
        # Симуляции, шедшие или стоявшие на паузе до перезапуска, → «Остановлена» с событием в журнале (§10).
        simulations_service.stop_interrupted(settings)
        # Часы сценария (записываются при первом создании БД) и синтетические заявки 101–104, идемпотентно.
        requests_service.seed_demo(settings, request_seeds)
        # Снимок дорожных маршрутов (INSERT OR IGNORE) — демо работает без сети.
        routing.load_snapshot(settings)
        # Демо-расчёт (seed_key = demo-1), идемпотентно; если ядро не готово — остаётся черновиком.
        orders_service.seed_demo_order(settings, reference, demo_order, app.state.osrm_transport)
        # Демо-архив рейсов для аналитики (seed_key уникален), от часов сценария, идемпотентно (§16.1).
        analytics_service.seed_archive(settings, reference, archive_seeds, app.state.osrm_transport)
        yield

    app = FastAPI(
        title="Pilot API",
        version=APP_VERSION,
        description=(
            "Демонстрационный дашборд логистики беспилотной доставки (Чаяндинское НГКМ). "
            "Все значения модельные, если не помечены `verified`; симуляция — не реальный полёт. "
            "Оценки и разбор сообщений выполняет модель DeepSeek через API провайдера; ответы проверяются сервером."
        ),
        lifespan=lifespan,
        generate_unique_id_function=_operation_id,
        separate_input_output_schemas=False,
    )
    app.state.settings = settings
    app.state.reference = reference
    app.state.osrm_transport = None  # httpx-транспорт OSRM; тесты подставляют httpx.MockTransport
    app.state.deepseek_transport = None  # httpx-транспорт провайдера модели DeepSeek; тесты подставляют свой

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )
    install_error_handlers(app)

    for module in (
        routes_reference,
        routes_routes,
        routes_calc,
        routes_orders,
        routes_simulations,
        routes_requests,
        routes_plans,
        routes_analytics,
        routes_ai,
        routes_incidents,
    ):
        app.include_router(module.router, prefix=API_PREFIX)
    return app


app = create_app()
