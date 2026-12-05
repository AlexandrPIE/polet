"""Контракт API: все Pydantic-модели Pilot (ARCHITECTURE §6, §9, §10, §12, §15).

Соглашения, общие для всех моделей:

- поля в snake_case, лишние поля запрещены (``extra="forbid"``);
- у каждого числового поля — суффикс единицы: ``_m``, ``_s``, ``_kg``, ``_rub``, ``_kmh``,
  ``_min``, ``_h``, ``_ms`` (м/с), ``_c`` (°C); безразмерные — доли (``*_fraction``,
  ``load_factor_*``, коэффициенты погоды) и счётчики (``units``, ``index``, ``seq``, ``*_count``);
- ``None``/``null`` — «Нет данных»; никогда не заменяется нулём;
- координаты — GeoJSON, порядок ``[lon, lat]``;
- модельное время (``*_s`` от момента планирования: создания расчёта или старта плана) и моменты
  (``datetime``, поля ``*_at``/``*_wall``) — разные величины;
- служебное время расчётов, сценариев и симуляций — UTC; моменты заявок и планов (``*_at``) —
  ISO 8601 со смещением сценария ``+09:00`` (тип ``ScenarioDateTime``: значение без смещения
  отклоняется, с другим смещением — приводится к ``+09:00``);
- идентификаторы расчётов, сценариев и симуляций — строки (UUID4), заявок и планов — целые числа;
- в моделях ответов поля без значений по умолчанию: ключ присутствует всегда, отсутствие
  значения — ``null``. Значения по умолчанию есть только у полей запросов, которые можно
  не передавать.
"""

from datetime import date, datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    ValidationInfo,
    field_validator,
    model_validator,
)

from app.config import SCENARIO_TZ, SCENARIO_UTC_OFFSET_MIN


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)


# ---------------------------------------------------------------------------
# Перечисления
# ---------------------------------------------------------------------------

Tri = Literal["yes", "no", "unknown"]
Mode = Literal["drone", "car", "helicopter"]
Precipitation = Literal["none", "light", "heavy"]
"""Осадки по возрастанию: нет, слабые, сильные."""
Connectivity = Literal["full", "partial", "unknown"]
DroneRouteChoice = Literal["direct", "detour"]
DRONE_ROUTE_DESCRIPTION = (
    "Маршрут дрона: direct — напрямую (через зоны без связи, с риском), detour — в обход зон по кратчайшей "
    "траектории. Если обход не построен, расчёт идёт по прямому"
)
ProvenanceKind = Literal["verified", "synthetic", "user_input", "unknown"]
PointRole = Literal["base", "site"]
WeatherPresetId = Literal["favorable", "cautious", "adverse"]
WeatherPresetChoice = Literal["favorable", "cautious", "adverse", "custom"]
CargoDirection = Literal["forward", "return"]
VehicleStatus = Literal["pass", "fail", "insufficient_data"]
FindingSeverity = Literal["fail", "insufficient", "risk", "info"]
PhaseKind = Literal[
    "prep", "wait_forward", "outbound", "unload", "site_charge", "wait_return", "load", "inbound", "handover",
    "service",
]
RoadRouteStatus = Literal["ok", "not_found", "snap_too_far", "unavailable"]
OrderStatus = Literal["draft", "calculated", "confirmed"]
"""``confirmed`` — расчёт подтверждён логистом и записан в журнал; пересчёт с другими входами снимает подтверждение."""
ScenarioKind = Literal["base", "cautious"]

FindingCode = Literal[
    # груз (7.2)
    "unit_overweight",
    "unit_overweight_return",
    "overweight_forward",
    "overweight_return",
    # площадки (дрон)
    "pad_unavailable_origin",
    "pad_unavailable_destination",
    "pad_unknown_origin",
    "pad_unknown_destination",
    # дальность и зарядка (дрон)
    "range_exceeded_leg",
    "range_exceeded_roundtrip_no_charging",
    "site_charging_unknown",
    "site_charging_used",
    "base_charging_missing",
    "base_charging_unknown",
    # погода (дрон, вертолёт)
    "weather_limit_missing",
    "weather_limit_exceeded",
    "weather_near_limit",
    # тарифы
    "tariff_missing",
    # дорожный маршрут (автомобиль)
    "road_route_not_found",
    "road_snap_too_far",
    "road_route_unavailable",
    # риски, на статус не влияют
    "comms_gap",
    "comms_unknown",
    "return_wait",
    "forward_wait",  # ожидание готовности прямого груза (фаза wait_forward)
    "deadline_missed",
    "return_deadline_missed",
    "empty_return",
    # простой (info)
    "downtime_rate_unknown",
    # план рейса (D21): прямая заявка не с базы — план недоступен
    "plan_origin_not_base",
]
"""Коды причин и рисков расчёта (ARCHITECTURE §7.1–7.6, §15.4)."""

SimulationRunStatus = Literal["created", "running", "paused", "completed", "stopped"]
"""Жизненный цикл симуляции: создана (не запускалась), идёт, на паузе, завершена,
остановлена (после перезапуска сервера)."""
FlightStatus = Literal[
    "planned", "preparing", "to_site", "arrived", "waiting_return", "returning", "completed", "stopped"
]
"""Состояние рейса (ARCHITECTURE §10, SPEC §10)."""
ForwardCargoStatus = Literal["waiting", "in_transit", "delivered"]
ReturnCargoStatus = Literal["none", "awaiting_ready", "awaiting_loading", "returning", "handed_over"]
LinkState = Literal["online", "lost"]
SimulationSpeedup = Literal[30, 60, 120, 300]
SimEventType = Literal[
    "simulation_started",
    "simulation_paused",
    "simulation_resumed",
    "simulation_restarted",
    "simulation_stopped",  # в т. ч. «Сервер перезапущен, симуляция остановлена»
    "cycle_started",
    "phase_started",  # payload: cycle_index, phase
    "forward_delivered",  # доставлена часть прямого груза; payload: cycle_index, units, kg
    "return_loaded",
    "return_handed_over",
    "comm_zone_entered",  # маршрут вошёл в модельную зону без связи (по плану)
    "comm_zone_exited",
    "flight_completed",
    "link_lost",
    "link_restored",  # «Связь восстановлена, получено N отложенных событий»; payload: late_count
]
ErrorCode = Literal[
    "validation_error",
    "not_found",
    "conflict",
    "upstream_unavailable",
    "not_implemented",
    "internal",
    # заявки и планы (ARCHITECTURE §15.3, §15.6), все — HTTP 409
    "version_conflict",
    "request_unavailable",
    "stale_preview",
    "idempotency_conflict",
    "lateness_not_accepted",
    "plan_not_confirmable",
    "plan_already_started",
]
RequestPriority = Literal["emergency", "urgent", "routine"]
"""Аварийная · Срочная · Плановая."""
RequestState = Literal["open", "assigned", "in_transit", "delivered", "cancelled"]
"""Открыта · Назначена · В пути · Доставлена · Отменена."""
CargoKind = Literal["part", "consumable", "sample", "other"]
"""Деталь · Расходные материалы · Пробы · Другое."""
PlanStatus = Literal["confirmed", "in_progress", "completed", "cancelled"]
PlanVariantKind = Literal["empty", "with_return"]
CandidateVerdict = Literal["on_time", "late", "restricted"]

# ---------------------------------------------------------------------------
# Базовые типы
# ---------------------------------------------------------------------------

Lon = Annotated[float, Field(ge=-180, le=180)]
Lat = Annotated[float, Field(ge=-90, le=90)]
LonLat = tuple[Lon, Lat]
"""Пара ``[lon, lat]`` (GeoJSON)."""
Fraction = Annotated[float, Field(ge=0, le=1)]
NonNegative = Annotated[float, Field(ge=0)]
Positive = Annotated[float, Field(gt=0)]
Name = Annotated[str, Field(min_length=1, max_length=120)]
Id = Annotated[str, Field(min_length=1, max_length=64)]
IntId = Annotated[int, Field(ge=1)]
"""Целый идентификатор заявки или плана (он же номер в интерфейсе: «№ 101», «План № 1»)."""
Version = Annotated[int, Field(ge=1)]
DowntimeRate = Annotated[float, Field(ge=0, le=100_000_000)]


def _to_scenario_offset(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("Укажите время со смещением часового пояса, например 2026-12-05T09:00:00+09:00")
    return value.astimezone(SCENARIO_TZ)


ScenarioDateTime = Annotated[datetime, AfterValidator(_to_scenario_offset)]
"""Момент заявки или плана: ISO 8601 со смещением. Без смещения — ошибка проверки;
другое смещение приводится к смещению сценария ``+09:00``; в ответах — всегда ``+09:00``."""


def _blank_to_none(value: str | None) -> str | None:
    return value or None


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


OptionalText = Annotated[Annotated[str, Field(max_length=200)] | None, AfterValidator(_blank_to_none)]
"""Необязательный текст: пустая строка (после обрезки пробелов) равна ``null``."""


class LineString(StrictModel):
    """GeoJSON LineString, координаты ``[lon, lat]``."""

    type: Literal["LineString"]
    coordinates: list[LonLat] = Field(min_length=2)


class Polygon(StrictModel):
    """GeoJSON Polygon: список колец, первое — внешнее, каждое замкнуто."""

    type: Literal["Polygon"]
    coordinates: list[list[LonLat]] = Field(min_length=1)


class Provenance(StrictModel):
    """Происхождение значения или группы значений.

    В ответах API все четыре ключа присутствуют всегда; при создании объекта (в справочниках
    и в коде) необязательные можно опустить — они станут ``null``.
    """

    kind: ProvenanceKind
    source_id: str | None = Field(description="id из справочника источников (`Source.id`)")
    note: str | None = Field(description="Пояснение по-русски; для synthetic — что это за модельное значение")
    as_of: date | None = Field(description="Дата источника, если известна")

    @model_validator(mode="before")
    @classmethod
    def _fill_optional(cls, data: Any) -> Any:
        if isinstance(data, dict):
            return {"source_id": None, "note": None, "as_of": None, **data}
        return data


# ---------------------------------------------------------------------------
# Справочники (ARCHITECTURE §5, §6)
# ---------------------------------------------------------------------------


class Anchor(StrictModel):
    """Географический ориентир OSM рядом с условной точкой. Координаты точки взяты из OSM."""

    description: str = Field(description="Строка «рядом с …», например «кустовая площадка»")
    provenance: Provenance


class Point(StrictModel):
    """Условная точка: база или площадка. Роль и название вымышлены, координаты — из OSM."""

    id: Id
    name: Name
    role: PointRole
    has_lab: bool
    lat: Lat
    lon: Lon
    pad: Tri = Field(description="Площадка взлёта/посадки")
    charging: Tri = Field(description="Зарядка дрона в точке")
    coverage_known: bool = Field(description="Оценивалось ли покрытие связи в районе точки")
    anchor: Anchor
    provenance: Provenance = Field(description="Происхождение роли, названия и инфраструктуры точки")


class Tariffs(StrictModel):
    """Тарифы. ``null`` — тариф отсутствует (стоимость будет «Нет данных»), ``0`` — заданный ноль."""

    fixed_rub: NonNegative | None = Field(description="Выезд/вылет, ₽ за цикл")
    per_km_rub: NonNegative | None = Field(description="₽ за км пробега")
    per_hour_rub: NonNegative | None = Field(description="₽ за час цикла")


class WeatherLimits(StrictModel):
    """Погодные пределы аппарата. ``null`` у предела — «не задано» (вердикт «Недостаточно данных»)."""

    wind_max_ms: NonNegative | None
    temp_min_c: float | None
    visibility_min_m: NonNegative | None
    precipitation_max: Precipitation | None


class Vehicle(StrictModel):
    """Транспортное средство. Поля, неприменимые к виду транспорта, — ``null``.

    Для дрона ``range_km``, ``reserve_factor`` и ``site_charge_min`` обязательны (проверяет загрузчик).
    ``weather_limits = null`` — у вида транспорта нет погодных пределов (автомобиль).
    """

    id: Id
    mode: Mode
    name: Name
    payload_kg: Positive
    speed_kmh: Positive
    range_km: Positive | None
    reserve_factor: Annotated[float, Field(gt=0, le=1)] | None = Field(description="Доля используемой дальности")
    prep_min: NonNegative
    unload_min: NonNegative = Field(description="Передача прямого груза на площадке")
    load_min: NonNegative = Field(description="Погрузка обратного груза на площадке")
    handover_min: NonNegative = Field(description="Передача обратного груза на базе")
    service_min: NonNegative
    site_charge_min: NonNegative | None
    tariffs: Tariffs
    weather_limits: WeatherLimits | None
    provenance: Provenance = Field(description="Происхождение характеристик и погодных пределов")
    tariffs_provenance: Provenance = Field(description="Происхождение тарифов")


class WeatherFactors(StrictModel):
    """Погодные коэффициенты (множители) скорости и дальности."""

    drone_speed: Positive
    drone_range: Positive
    car_speed: Positive
    helicopter_speed: Positive


class Weather(StrictModel):
    """Погода рейса (модельная). ``preset = custom`` — пользователь изменил значения."""

    preset: WeatherPresetChoice
    temperature_c: float
    wind_ms: NonNegative
    precipitation: Precipitation
    visibility_m: NonNegative
    factors: WeatherFactors


class WeatherPreset(StrictModel):
    """Погодный сценарий справочника. ``weather.preset`` совпадает с ``id``."""

    id: WeatherPresetId
    name: Name
    weather: Weather
    provenance: Provenance


class CommZone(StrictModel):
    """Модельная зона без сотовой связи (круг). ``geometry`` — многоугольник для карты, строит backend."""

    id: Id
    name: Name
    center_lat: Lat
    center_lon: Lon
    radius_m: Positive
    kind: Literal["no_coverage"]
    geometry: Polygon
    provenance: Provenance


class CargoPreset(StrictModel):
    id: Id
    name: Name
    direction: CargoDirection
    provenance: Provenance


class AirWaypoints(StrictModel):
    """Промежуточные точки модельного воздушного маршрута для пары (в обратном направлении — в обратном порядке)."""

    origin_id: Id
    destination_id: Id
    waypoints: list[LonLat] = Field(min_length=1)


class Defaults(StrictModel):
    """Значения по умолчанию для нового расчёта, плана рейса, симуляции и маршрутизации."""

    origin_id: Id
    destination_id: Id
    drone_id: Id = Field(description="Дрон свободного расчёта по умолчанию")
    plan_drone_id: Id = Field(description="Дрон плана рейса по умолчанию")
    weather_preset: WeatherPresetId
    downtime_rate_rub_per_min: NonNegative
    deadline_h: Positive
    simulation_speedup: SimulationSpeedup
    simulation_speedups: list[SimulationSpeedup]
    road_snap_max_m: Positive
    osrm_timeout_s: Positive
    near_limit_ratio: Annotated[float, Field(gt=0, le=1)] = Field(description="Порог «близко к пределу»")
    air_waypoints: list[AirWaypoints] = Field(description="Обычно пусто: воздушный маршрут — отрезок")
    provenance: Provenance


SourceCategory = Literal["geodata", "routing", "basemap", "elevation", "case", "team_input", "model"]


class Source(StrictModel):
    """Источник данных для раздела «О проекте» и ссылок из ``Provenance.source_id``."""

    id: Id
    name: Name
    category: SourceCategory
    kind: ProvenanceKind = Field(description="Тип происхождения данных из этого источника")
    url: str | None
    license: str | None
    as_of: date | None
    used_for: str = Field(description="Для чего используется в Pilot, по-русски")


class UnitInfo(StrictModel):
    """Расшифровка суффикса единицы в именах полей API."""

    suffix: str
    unit: str
    quantity: str


class Reference(StrictModel):
    """Все справочники: ответ ``GET /api/reference``."""

    formula_version: str
    points: list[Point]
    vehicles: list[Vehicle]
    weather_presets: list[WeatherPreset]
    comm_zones: list[CommZone]
    cargo_presets: list[CargoPreset]
    defaults: Defaults
    sources: list[Source]
    units: list[UnitInfo]


# ---------------------------------------------------------------------------
# Входные данные расчёта (ARCHITECTURE §6)
# ---------------------------------------------------------------------------


class ForwardCargo(StrictModel):
    """Прямой груз: ``units`` одинаковых единиц общим весом ``weight_kg``.

    ``ready_after_min`` — готовность к отправке, минуты от момента планирования.
    """

    name: Name
    units: int = Field(ge=1, le=10_000, strict=True)
    weight_kg: float = Field(gt=0, le=100_000)
    divisible: bool
    ready_after_min: float = Field(ge=0, le=10_080)


class ReturnCargo(StrictModel):
    """Обратный груз: ``units`` одинаковых мест общим весом ``weight_kg``.

    ``ready_after_min`` — готовность на площадке, минуты от момента планирования.
    """

    name: Name
    units: int = Field(ge=1, le=10_000, strict=True)
    weight_kg: float = Field(gt=0, le=100_000)
    ready_after_min: float = Field(ge=0, le=10_080)
    divisible: bool


class Infrastructure(StrictModel):
    pad_origin: Tri
    pad_destination: Tri
    charging_base: Tri
    charging_site: Tri
    connectivity: Connectivity


class VehicleOverride(StrictModel):
    """Переопределение параметров транспорта пользователем.

    ``speed_kmh = null`` — скорость из справочника. ``tariffs = null`` — тарифы из справочника;
    объект — полная замена всех трёх тарифов (``null`` внутри — тариф отсутствует).
    """

    speed_kmh: float | None = Field(gt=0, le=1_000)
    tariffs: Tariffs | None


class VehicleOverrides(StrictModel):
    """Переопределения по видам транспорта; ``null`` — без изменений."""

    drone: VehicleOverride | None
    car: VehicleOverride | None
    helicopter: VehicleOverride | None


class ScenarioParams(StrictModel):
    """Условия расчёта, общие для свободного расчёта и плана рейса: дрон, погода, инфраструктура,
    переопределения транспорта, маршрут дрона. Автомобиль и вертолёт — единственные в справочнике."""

    drone_id: Id
    weather: Weather
    infrastructure: Infrastructure
    vehicle_overrides: VehicleOverrides
    drone_route: DroneRouteChoice = Field(default="direct", description=DRONE_ROUTE_DESCRIPTION)


def _check_downtime_rate(rate: float | None, applies: bool | None) -> float | None:
    if applies is False and rate is not None:
        raise ValueError("Ставка простоя указывается только при простое производства; без простоя — пустое значение")
    return rate


class CalcInputs(StrictModel):
    """Полный снимок входных данных свободного расчёта. Все поля обязательны.

    ``return_cargo = null`` — без обратного груза. ``drone_id``, ``weather``, ``infrastructure``,
    ``vehicle_overrides`` — те же поля, что в ``ScenarioParams``. ``downtime_applies = false`` — простоя
    нет, ставка обязана быть ``null``; при ``true`` ставка ``null`` — неизвестна («Нет данных»), ``0`` — заданный ноль.
    """

    origin_id: Id
    destination_id: Id
    forward: ForwardCargo
    return_cargo: ReturnCargo | None
    deadline_h: float = Field(gt=0, le=720)
    drone_id: Id
    weather: Weather
    infrastructure: Infrastructure
    vehicle_overrides: VehicleOverrides
    downtime_applies: bool
    downtime_rate_rub_per_min: DowntimeRate | None
    drone_route: DroneRouteChoice = Field(default="direct", description=DRONE_ROUTE_DESCRIPTION)

    @field_validator("destination_id")
    @classmethod
    def _points_differ(cls, v: str, info: ValidationInfo) -> str:
        if info.data.get("origin_id") == v:
            raise ValueError("Пункты отправления и назначения должны различаться")
        return v

    @field_validator("downtime_rate_rub_per_min")
    @classmethod
    def _rate_only_with_downtime(cls, v: float | None, info: ValidationInfo) -> float | None:
        return _check_downtime_rate(v, info.data.get("downtime_applies"))

    def scenario_params(self) -> ScenarioParams:
        """Условия расчёта из плоских полей."""
        return ScenarioParams(
            drone_id=self.drone_id,
            weather=self.weather,
            infrastructure=self.infrastructure,
            vehicle_overrides=self.vehicle_overrides,
            drone_route=self.drone_route,
        )


class ForwardCargoDraft(StrictModel):
    name: str | None = Field(default=None, max_length=120)
    units: int | None = Field(default=None, ge=1, le=10_000, strict=True)
    weight_kg: float | None = Field(default=None, gt=0, le=100_000)
    divisible: bool | None = None
    ready_after_min: float | None = Field(default=None, ge=0, le=10_080)


class ReturnCargoDraft(StrictModel):
    name: str | None = Field(default=None, max_length=120)
    units: int | None = Field(default=None, ge=1, le=10_000, strict=True)
    weight_kg: float | None = Field(default=None, gt=0, le=100_000)
    ready_after_min: float | None = Field(default=None, ge=0, le=10_080)
    divisible: bool | None = None


class OrderDraft(StrictModel):
    """Черновик расчёта: те же поля, что в ``CalcInputs``, все необязательные.

    Валидный ``CalcInputs`` — всегда валидный ``OrderDraft``. Отсутствующее поле и ``null`` равнозначны
    («не заполнено»), кроме ``return_cargo``: ``null`` — обратного груза нет. Черновик не различает
    «ставка не заполнена» и «ставка неизвестна»: это решается при проверке как ``CalcInputs``.
    """

    origin_id: Id | None = None
    destination_id: Id | None = None
    forward: ForwardCargoDraft | None = None
    return_cargo: ReturnCargoDraft | None = None
    deadline_h: float | None = Field(default=None, gt=0, le=720)
    drone_id: Id | None = None
    weather: Weather | None = None
    infrastructure: Infrastructure | None = None
    vehicle_overrides: VehicleOverrides | None = None
    downtime_applies: bool | None = None
    downtime_rate_rub_per_min: DowntimeRate | None = None
    drone_route: DroneRouteChoice | None = None


# ---------------------------------------------------------------------------
# Маршруты (ARCHITECTURE §8)
# ---------------------------------------------------------------------------


class CommSegment(StrictModel):
    """Участок маршрута внутри зоны без связи, в долях длины маршрута."""

    zone_id: Id
    from_fraction: Fraction
    to_fraction: Fraction


class AirRoute(StrictModel):
    """Модельный воздушный маршрут: линия, не траектория и не разрешение на полёт."""

    origin_id: Id
    destination_id: Id
    geometry: LineString
    distance_m: NonNegative = Field(description="Сумма гаверсинусов звеньев геометрии")
    comm_segments: list[CommSegment] = Field(description="По возрастанию from_fraction")
    default_connectivity: Connectivity = Field(
        description="Связь на маршруте по правилу §5.4 — значение по умолчанию для infrastructure.connectivity"
    )
    provenance: Provenance
    detour: "AirRoute | None" = Field(
        default=None,
        description=(
            "Обход модельных зон без связи по кратчайшей траектории (у самого обхода — null). "
            "null — прямой маршрут зоны не пересекает или обход не построен"
        ),
    )


class RoadRoute(StrictModel):
    """Дорожный маршрут или причина его отсутствия. При ``status != ok`` расстояние и геометрия — ``null``."""

    origin_id: Id
    destination_id: Id
    status: RoadRouteStatus
    distance_m: NonNegative | None
    geometry: LineString | None
    duration_s: NonNegative | None = Field(description="Справочная длительность OSRM; в расчёт не входит")
    snap_origin_m: NonNegative | None = Field(description="Расстояние привязки пункта отправления к дороге")
    snap_destination_m: NonNegative | None
    provider: str
    fetched_at: datetime | None
    from_cache: bool
    provenance: Provenance


# ---------------------------------------------------------------------------
# Разрешённые параметры и результат расчёта (ARCHITECTURE §6, §7)
# ---------------------------------------------------------------------------


class ResolvedVehicles(StrictModel):
    drone: Vehicle
    car: Vehicle
    helicopter: Vehicle


class LegCargo(StrictModel):
    """Груз одного направления на входе ядра: ``units`` одинаковых мест общим весом ``weight_kg``.

    Время — секунды от момента планирования (``t = 0``). ``deadline_s`` может быть ≤ 0 (срок истёк до старта);
    ``null`` — срока нет (обратный груз свободного расчёта).
    """

    request_id: IntId | None = Field(description="Заявка, из которой взят груз; null — свободный расчёт или ручной ввод")
    name: Name
    units: int = Field(ge=1)
    weight_kg: Positive
    divisible: bool
    ready_s: NonNegative
    deadline_s: float | None


class ResolvedParams(StrictModel):
    """Всё, что нужно чистой функции ``engine.calculate``; единственный вход ядра.

    Собирает сервис: из ``CalcInputs`` (свободный расчёт: ``ready_s = ready_after_min × 60``,
    ``deadline_s = deadline_h × 3600`` у прямого груза, у обратного срока нет) или из заявок (план, §15.4).
    ``CalcInputs`` внутрь не кладётся.

    ``vehicles`` — из справочника с применёнными ``scenario.vehicle_overrides``; погодные коэффициенты
    НЕ применены (их применяет ядро). ``provenance_map`` — путь поля → происхождение; пути условий
    относительно ``ScenarioParams`` (``weather.wind_ms``, ``infrastructure.charging_site``), грузов и простоя —
    плоские, как в ``CalcInputs`` (``forward.weight_kg``, ``downtime_rate_rub_per_min``), параметров
    транспорта — ``vehicles.<mode>.<поле>`` (``vehicles.drone.speed_kmh``, ``vehicles.drone.tariffs.per_km_rub``).
    """

    origin: Point
    destination: Point
    scenario: ScenarioParams
    vehicles: ResolvedVehicles
    forward: LegCargo
    return_cargo: LegCargo | None
    downtime_applies: bool
    downtime_rate_rub_per_min: DowntimeRate | None = Field(description="null — ставка неизвестна или простоя нет")
    air_route: AirRoute
    road_route: RoadRoute
    near_limit_ratio: Annotated[float, Field(gt=0, le=1)]
    provenance_map: dict[str, Provenance]

    @property
    def drone_air_route(self) -> AirRoute:
        """Маршрут дрона: обход зон без связи, если он выбран и построен; иначе прямой."""
        if self.scenario.drone_route == "detour" and self.air_route.detour is not None:
            return self.air_route.detour
        return self.air_route

    @field_validator("downtime_rate_rub_per_min")
    @classmethod
    def _rate_only_with_downtime(cls, v: float | None, info: ValidationInfo) -> float | None:
        return _check_downtime_rate(v, info.data.get("downtime_applies"))


class Finding(StrictModel):
    """Причина или риск. ``message`` — по-русски, с числами; ``data`` — параметры (параметр, значение, предел…)."""

    code: FindingCode
    severity: FindingSeverity
    message: str
    data: dict[str, Any]


class Phase(StrictModel):
    """Фаза расписания. ``duration_s = end_s − start_s`` всегда выводится из границ: переданное значение
    пересчитывается, а снимки, сохранённые до появления поля, читаются без него."""

    kind: PhaseKind
    start_s: NonNegative
    end_s: NonNegative
    duration_s: NonNegative = Field(description="Длительность фазы: end_s − start_s")

    @model_validator(mode="before")
    @classmethod
    def _derive_duration(cls, data: Any) -> Any:
        if isinstance(data, dict) and _is_number(data.get("start_s")) and _is_number(data.get("end_s")):
            data = {**data, "duration_s": data["end_s"] - data["start_s"]}
        return data


class Cycle(StrictModel):
    """Цикл: от начала ``prep`` до конца ``service``. ``index`` начинается с 1."""

    index: int = Field(ge=1)
    forward_units: int = Field(ge=0)
    forward_kg: NonNegative
    return_units: int = Field(ge=0)
    return_kg: NonNegative
    phases: list[Phase]
    forward_delivered_s: NonNegative | None = Field(description="Конец unload; null — в цикле нет прямого груза")
    site_departure_s: NonNegative = Field(description="Начало inbound — отправление с площадки")
    landed_s: NonNegative = Field(description="Конец inbound")
    return_delivered_s: NonNegative | None = Field(description="Конец handover; null — обратное плечо порожнее")
    end_s: NonNegative
    distance_m: NonNegative = Field(description="Пробег цикла туда и обратно")
    cost_rub: float | None


class Downtime(StrictModel):
    """Потери от простоя (§7.6).

    ``duration_min = ceil(last_forward_delivery_s / 60)`` — единственное округление ядра.
    ``applies = false`` — простоя нет: ``rate_rub_per_min = null``, ``loss_rub = 0`` (заявленное отсутствие,
    не «Нет данных»). ``applies = true`` и ставка ``null`` — ставка неизвестна, ``loss_rub = null``.
    """

    applies: bool
    duration_min: int = Field(ge=0)
    rate_rub_per_min: NonNegative | None
    loss_rub: NonNegative | None

    @model_validator(mode="after")
    def _consistent(self) -> "Downtime":
        if not self.applies and (self.rate_rub_per_min is not None or self.loss_rub != 0):
            raise ValueError("Без простоя ставка — null, потери — 0")
        if self.applies and self.rate_rub_per_min is None and self.loss_rub is not None:
            raise ValueError("При неизвестной ставке потери — null")
        return self


class VsCar(StrictModel):
    """Разность с автомобилем: положительная — дороже / медленнее автомобиля.

    ``time_diff_s`` — по ``last_forward_delivery_s``; ``total_diff_rub`` — по ``total_with_downtime_rub``
    (итог с простоем). Каждое поле — только при обоих значениях.
    """

    cost_diff_rub: float | None
    time_diff_s: float | None
    total_diff_rub: float | None = Field(description="Итог с простоем минус итог автомобиля")
    downtime_diff_rub: float | None = Field(description="Потери от простоя минус потери автомобиля")


class VehicleResult(StrictModel):
    """Результат по виду транспорта. Показатели — только при ``status = pass``, иначе ``null`` (D12).

    Все ``*_s`` — от момента планирования. Сроки — по каждому грузу отдельно, по передаче его последнего
    места; срока нет — ``*_deadline_met`` и ``*_late_s`` равны ``null``.
    """

    mode: Mode
    vehicle_id: Id
    status: VehicleStatus
    findings: list[Finding]
    route_distance_m: NonNegative | None = Field(description="Длина плеча в одну сторону")
    effective_speed_kmh: Positive | None = Field(description="Скорость с переопределением и погодным коэффициентом")
    usable_range_m: NonNegative | None = Field(description="Дрон: дальность × запас × погодный коэффициент")
    cycles_count: int | None = Field(ge=1)
    cycles: list[Cycle] | None
    first_forward_delivery_s: NonNegative | None
    last_forward_delivery_s: NonNegative | None
    return_pickup_s: NonNegative | None = Field(description="Начало первой фазы load; null — обратного груза нет")
    return_wait_s: NonNegative | None = Field(description="Сумма фаз wait_return")
    return_delivered_s: NonNegative | None = Field(description="Конец handover последнего цикла с обратным грузом")
    returned_to_base_s: NonNegative | None
    completed_s: NonNegative | None = Field(description="Конец последнего цикла — транспорт свободен")
    cost_total_rub: float | None
    cost_per_unit_rub: float | None
    load_factor_forward: NonNegative | None
    load_factor_return: NonNegative | None
    deadline_met: bool | None = Field(description="Прямой груз в срок")
    forward_late_s: NonNegative | None = Field(description="Опоздание прямого груза, 0 — в срок")
    return_deadline_met: bool | None
    return_late_s: NonNegative | None
    downtime: Downtime | None
    total_with_downtime_rub: float | None
    vs_car: VsCar | None = Field(description="null у самого автомобиля")


class VehicleResults(StrictModel):
    drone: VehicleResult
    car: VehicleResult
    helicopter: VehicleResult

    @model_validator(mode="before")
    @classmethod
    def _backfill_total_diff(cls, data: Any) -> Any:
        """Снимки, сохранённые до появления ``vs_car.total_diff_rub`` / ``downtime_diff_rub``: поля восстанавливаются
        из итогов и потерь от простоя (то же правило, что ``costs.vs_car``), чтобы старые расчёты и планы читались
        без пересчёта."""
        if not isinstance(data, dict) or not isinstance(data.get("car"), dict):
            return data
        car = data["car"]
        out = dict(data)
        for mode in ("drone", "helicopter"):
            result = data.get(mode)
            if not isinstance(result, dict) or not isinstance(result.get("vs_car"), dict):
                continue
            vs = dict(result["vs_car"])
            if "total_diff_rub" not in vs:
                vs["total_diff_rub"] = _saving(result.get("total_with_downtime_rub"), car.get("total_with_downtime_rub"))
            if "downtime_diff_rub" not in vs:
                vs["downtime_diff_rub"] = _saving(downtime_loss_of(result), downtime_loss_of(car))
            out[mode] = {**result, "vs_car": vs}
        return out


class DroneVs(StrictModel):
    """Выгода дрона перед другим видом транспорта: положительная — дрон дешевле / быстрее.

    ``total_saving_rub`` — по ``total_with_downtime_rub`` (итог с простоем), ``time_saving_s`` — по
    ``last_forward_delivery_s``, ``cost_saving_rub`` — по стоимости перевозки, ``downtime_saving_rub`` — по потерям
    от простоя. Каждое поле — только при обоих значениях.
    """

    total_saving_rub: float | None = Field(description="Итог с простоем другого транспорта минус итог дрона")
    time_saving_s: float | None = Field(description="Доставка другим транспортом минус доставка дроном")
    cost_saving_rub: float | None = Field(description="Перевозка другим транспортом минус перевозка дроном")
    downtime_saving_rub: float | None = Field(description="Потери от простоя другого транспорта минус потери дрона")


class DroneAdvantage(StrictModel):
    """Выгода дрона перед автомобилем и вертолётом. ``null`` — дрон или сравниваемый транспорт не проходит проверку."""

    car: DroneVs | None
    helicopter: DroneVs | None


def _saving(other: Any, own: Any) -> float | None:
    return None if other is None or own is None else other - own


def downtime_loss_of(result: dict[str, Any]) -> Any:
    """Потери от простоя из словаря результата транспорта; ``None`` — нет данных."""
    downtime = result.get("downtime")
    return downtime.get("loss_rub") if isinstance(downtime, dict) else None


def drone_vs_from(drone: dict[str, Any], other: dict[str, Any]) -> dict[str, Any] | None:
    """Правило выгоды дрона (то же для расчёта и для старых снимков): только когда оба проходят проверку."""
    if drone.get("status") != "pass" or other.get("status") != "pass":
        return None
    return {
        "total_saving_rub": _saving(other.get("total_with_downtime_rub"), drone.get("total_with_downtime_rub")),
        "time_saving_s": _saving(other.get("last_forward_delivery_s"), drone.get("last_forward_delivery_s")),
        "cost_saving_rub": _saving(other.get("cost_total_rub"), drone.get("cost_total_rub")),
        "downtime_saving_rub": _saving(downtime_loss_of(other), downtime_loss_of(drone)),
    }


class Recommendation(StrictModel):
    mode: Mode | None
    reason: str


class BreakEven(StrictModel):
    """Порог ставки простоя, при котором дрон и автомобиль равны по совокупным затратам."""

    rate_rub_per_min: float | None
    note: str


class DowntimeVsBest(StrictModel):
    """Потери от простоя сверх лучшего варианта: потери транспорта минус потери рекомендованного (``recommendation``).

    ``null`` — у самого рекомендованного, без рекомендации, транспорт не проходит проверку или потери неизвестны.
    """

    drone: float | None
    car: float | None
    helicopter: float | None


def downtime_vs_best_from(vehicles: dict[str, Any], best_mode: Any) -> dict[str, Any]:
    """Правило «потери сверх лучшего» (то же для расчёта и для старых снимков)."""
    out: dict[str, Any] = {"drone": None, "car": None, "helicopter": None}
    best = vehicles.get(best_mode) if isinstance(best_mode, str) else None
    if not isinstance(best, dict):
        return out
    best_loss = downtime_loss_of(best)
    for mode in out:
        result = vehicles.get(mode)
        if mode != best_mode and isinstance(result, dict) and result.get("status") == "pass":
            out[mode] = _saving(downtime_loss_of(result), best_loss)
    return out


class CalculationResult(StrictModel):
    formula_version: str
    calculated_at: datetime
    resolved: ResolvedParams
    vehicles: VehicleResults
    recommendation: Recommendation
    break_even: BreakEven
    drone_advantage: DroneAdvantage = Field(description="Выгода дрона перед автомобилем и вертолётом с учётом простоя")
    downtime_vs_best: DowntimeVsBest = Field(description="Потери от простоя сверх лучшего варианта (рекомендации)")
    assumptions: list[str]

    @model_validator(mode="before")
    @classmethod
    def _backfill_downtime_vs_best(cls, data: Any) -> Any:
        """``downtime_vs_best`` — производное от итогов и рекомендации: восстанавливается у старых снимков."""
        if not isinstance(data, dict) or data.get("downtime_vs_best") is not None:
            return data
        vehicles = data.get("vehicles")
        if isinstance(vehicles, VehicleResults):
            vehicles = vehicles.model_dump()
        recommendation = data.get("recommendation")
        if isinstance(recommendation, Recommendation):
            recommendation = recommendation.model_dump()
        if not isinstance(vehicles, dict) or not isinstance(recommendation, dict):
            return data
        return {**data, "downtime_vs_best": downtime_vs_best_from(vehicles, recommendation.get("mode"))}

    @model_validator(mode="before")
    @classmethod
    def _backfill_drone_advantage(cls, data: Any) -> Any:
        """``drone_advantage`` — производное от итогов по транспорту: восстанавливается у снимков, сохранённых до его
        появления или до появления его полей (``downtime_saving_rub``)."""
        if not isinstance(data, dict):
            return data
        current = data.get("drone_advantage")
        if isinstance(current, DroneAdvantage):
            return data
        if isinstance(current, dict) and all(
            v is None or (isinstance(v, dict) and "downtime_saving_rub" in v) for v in current.values()
        ):
            return data
        vehicles = data.get("vehicles")
        if isinstance(vehicles, VehicleResults):
            vehicles = vehicles.model_dump()
        if not isinstance(vehicles, dict) or not all(isinstance(vehicles.get(m), dict) for m in ("drone", "car", "helicopter")):
            return data
        drone = vehicles["drone"]
        return {
            **data,
            "drone_advantage": {
                "car": drone_vs_from(drone, vehicles["car"]),
                "helicopter": drone_vs_from(drone, vehicles["helicopter"]),
            },
        }


# ---------------------------------------------------------------------------
# Расчёты и сценарии (ARCHITECTURE §9, §12). В коде и API — ``orders``; в интерфейсе — «расчёт» (D17)
# ---------------------------------------------------------------------------


class VehicleBrief(StrictModel):
    status: VehicleStatus
    last_forward_delivery_s: NonNegative | None
    cost_total_rub: float | None
    total_with_downtime_rub: float | None


class VehicleBriefs(StrictModel):
    drone: VehicleBrief
    car: VehicleBrief
    helicopter: VehicleBrief


class DroneRouteRecord(StrictModel):
    """Маршрут дрона для журнала: по какому посчитан расчёт и был ли выбор."""

    route: DroneRouteChoice = Field(description="Маршрут, по которому посчитан расчёт (как ResolvedParams.drone_air_route)")
    had_choice: bool = Field(
        description="Был выбор: прямая линия пересекает зону без связи и обход построен. false — маршрут единственный"
    )


class CalculationSummary(StrictModel):
    """Сводка последнего расчёта базового сценария для списка расчётов."""

    scenario_id: Id
    calculated_at: datetime
    formula_version: str
    recommended_mode: Mode | None
    vehicles: VehicleBriefs
    drone_route: DroneRouteRecord | None = Field(
        default=None, description="Маршрут дрона, по которому посчитан расчёт; null — нет данных (старый снимок)"
    )


class SimulationSummary(StrictModel):
    """Краткие сведения о симуляции: задан либо ``scenario_id`` (симуляция расчёта), либо ``plan_id``."""

    id: Id
    scenario_id: Id | None
    plan_id: IntId | None
    status: SimulationRunStatus
    updated_at: datetime


class OrderSummary(StrictModel):
    """Строка списка расчётов (``GET /api/orders``)."""

    id: Id
    title: str
    is_demo: bool = Field(description="Демо-расчёт: удалить нельзя")
    status: OrderStatus
    origin_id: Id | None
    destination_id: Id | None
    created_at: datetime
    updated_at: datetime
    last_calculation: CalculationSummary | None
    last_simulation: SimulationSummary | None


class Scenario(StrictModel):
    """Сценарий расчёта: входы + результат.

    ``inputs`` — текущие входы (у черновика могут быть неполными). Входы, по которым посчитан результат,
    хранятся вместе с ним (``scenarios.result_inputs_json``); ``result_matches_inputs = false`` — входы
    изменены после расчёта, результат устарел.
    """

    id: Id
    kind: ScenarioKind
    name: str
    inputs: OrderDraft
    result: CalculationResult | None
    result_matches_inputs: bool
    formula_version: str | None
    calculated_at: datetime | None
    updated_at: datetime


def chosen_drone_route(result: "CalculationResult") -> DroneRouteRecord:
    """Маршрут дрона расчёта: выбранный логистом, если был выбор; иначе единственный (прямой)."""
    resolved = result.resolved
    had_choice = resolved.air_route.detour is not None
    route: DroneRouteChoice = resolved.scenario.drone_route if had_choice else "direct"
    return DroneRouteRecord(route=route, had_choice=had_choice)


class OrderDetail(StrictModel):
    """Расчёт со сценариями (базовый первым). Ответ всех операций, меняющих расчёт."""

    id: Id
    title: str
    is_demo: bool
    status: OrderStatus
    created_at: datetime
    updated_at: datetime
    scenarios: list[Scenario]
    last_simulation: SimulationSummary | None


class OrderCreate(StrictModel):
    """``POST /api/orders``. ``calculate = true`` — черновик проверяется как ``CalcInputs`` (422 с путями полей),
    рассчитывается и сохраняется; иначе сохраняется как есть. ``title = null`` — название строится автоматически."""

    title: str | None = Field(default=None, max_length=120)
    draft: OrderDraft
    calculate: bool = False


class OrderUpdate(StrictModel):
    """``PUT /api/orders/{id}``: новое название и/или черновик базового сценария (без пересчёта)."""

    title: str | None = Field(default=None, max_length=120)
    draft: OrderDraft | None = None


class OrderCalculateRequest(StrictModel):
    """``POST /api/orders/{id}/calculate``. ``inputs`` — заменить входы базового сценария и рассчитать;
    ``null`` — рассчитать сохранённый черновик (422, если он неполный)."""

    inputs: CalcInputs | None = None


class ScenarioUpdate(StrictModel):
    """``PUT /api/orders/{id}/scenarios/{sid}``: новые входы сценария → пересчёт и сохранение."""

    inputs: CalcInputs
    name: str | None = Field(default=None, max_length=120)


class InputDifference(StrictModel):
    """Различие входов: путь относительно ``CalcInputs`` (``weather.wind_ms``) и значения в обоих сценариях."""

    path: str
    a: Any
    b: Any


class SecondsDelta(StrictModel):
    """Показатель времени дрона в сценариях A и B. ``delta_s = b_s − a_s`` — только при обоих значениях,
    иначе ``null``; одинаковые значения дают ``0``."""

    a_s: float | None
    b_s: float | None
    delta_s: float | None


class RubDelta(StrictModel):
    """Денежный показатель дрона в сценариях A и B. ``delta_rub = b_rub − a_rub`` — только при обоих
    значениях, иначе ``null``; одинаковые значения дают ``0``."""

    a_rub: float | None
    b_rub: float | None
    delta_rub: float | None


class ScenarioResultsDiff(StrictModel):
    """Итоги дрона в двух сценариях и их разности ``B − A`` (положительная — в B дольше / позже / дороже).

    Берутся из сохранённых результатов сценариев так же, как их отдаёт ``OrderDetail``: результат, устаревший
    относительно текущих входов, тоже участвует, признак — ``*_result_matches_inputs = false``.
    Сценарий без результата — ``*_status = null`` и ``null`` во всех его значениях. Показатели — только при
    статусе дрона «проходит» (D12), поэтому при другом статусе значения и разности — ``null``.
    """

    a_status: VehicleStatus | None = Field(description="Статус проверки дрона в A; null — сценарий не рассчитан")
    b_status: VehicleStatus | None = Field(description="Статус проверки дрона в B; null — сценарий не рассчитан")
    status_differs: bool = Field(description="Статусы дрона в A и B различаются (в т. ч. рассчитан только один)")
    a_result_matches_inputs: bool
    b_result_matches_inputs: bool
    last_forward_delivery: SecondsDelta = Field(description="Передача последнего места прямого груза")
    return_delivered: SecondsDelta = Field(description="Передача последнего места обратного груза")
    returned_to_base: SecondsDelta = Field(description="Возвращение на базу после последнего цикла")
    cost_total: RubDelta = Field(description="Стоимость перевозки")
    downtime_loss: RubDelta = Field(description="Потери от простоя")
    total_with_downtime: RubDelta = Field(description="Итог с простоем")


class ScenarioDiff(StrictModel):
    """Ответ ``GET /api/orders/{id}/scenarios/diff?a&b``: различия текущих входов и разности итогов дрона."""

    a_id: Id
    b_id: Id
    differences: list[InputDifference]
    count: int = Field(ge=0)
    results: ScenarioResultsDiff


# ---------------------------------------------------------------------------
# Часы сценария (ARCHITECTURE §15.2)
# ---------------------------------------------------------------------------


class Clock(StrictModel):
    """Часы сценария: зафиксированный момент «сейчас» для очереди и планов. Часы стоят; симуляция их не двигает."""

    now_at: ScenarioDateTime
    utc_offset_min: int = Field(description=f"Смещение сценария от UTC в минутах, всегда {SCENARIO_UTC_OFFSET_MIN}")
    fixed: bool = Field(description="Часы зафиксированы (всегда true)")
    label: str


# ---------------------------------------------------------------------------
# Заявки (ARCHITECTURE §15.3)
# ---------------------------------------------------------------------------


class RequestCargo(StrictModel):
    """Груз заявки: ``units`` одинаковых мест общей массой ``weight_kg`` (масса места = weight_kg / units)."""

    name: Name
    kind: CargoKind
    units: int = Field(ge=1, le=10_000, strict=True)
    weight_kg: float = Field(gt=0, le=100_000)
    divisible: bool


class RequestFields(StrictModel):
    """Поля заявки, которые задаёт оператор, кроме точек. Общая часть ``RequestCreate`` и ``ManualReturn``.

    Проверки: ``deadline_at > ready_at``; аварийная заявка — с непустой причиной; без простоя ставка — ``null``,
    с простоем — число ≥ 0 или ``null`` (неизвестна). Готовность может быть раньше создания, срок — уже в прошлом.
    """

    recipient_unit: OptionalText = Field(default=None, description="Подразделение-получатель, например «Лаборатория»")
    cargo: RequestCargo
    ready_at: ScenarioDateTime = Field(description="Готовность груза к выдаче")
    deadline_at: ScenarioDateTime = Field(description="Крайний срок получения")
    priority: RequestPriority
    reason: OptionalText = Field(default=None, validate_default=True, description="Причина срочности")
    causes_downtime: bool = Field(description="Задержка вызывает простой производства")
    downtime_rate_rub_per_min: DowntimeRate | None = Field(description="null — ставка неизвестна или простоя нет")

    @field_validator("deadline_at")
    @classmethod
    def _deadline_after_ready(cls, v: datetime, info: ValidationInfo) -> datetime:
        ready = info.data.get("ready_at")
        if ready is not None and v <= ready:
            raise ValueError("Срок должен быть позже готовности")
        return v

    @field_validator("reason")
    @classmethod
    def _emergency_needs_reason(cls, v: str | None, info: ValidationInfo) -> str | None:
        if info.data.get("priority") == "emergency" and not v:
            raise ValueError("Для аварийной заявки укажите причину")
        return v

    @field_validator("downtime_rate_rub_per_min")
    @classmethod
    def _rate_only_with_downtime(cls, v: float | None, info: ValidationInfo) -> float | None:
        return _check_downtime_rate(v, info.data.get("causes_downtime"))


class ManualReturn(RequestFields):
    """Ручной обратный груз плана: поля ``RequestCreate`` без точек — они равны Б и А прямой заявки."""


class RequestCreate(RequestFields):
    """``POST /api/requests``. ``created_at`` ставит сервер по часам сценария; точки — два разных id справочника."""

    origin_id: Id
    destination_id: Id

    @field_validator("destination_id")
    @classmethod
    def _points_differ(cls, v: str, info: ValidationInfo) -> str:
        if info.data.get("origin_id") == v:
            raise ValueError("Пункты отправления и назначения должны различаться")
        return v


_NOT_NULLABLE_UPDATE_FIELDS = (
    "origin_id", "destination_id", "cargo", "ready_at", "deadline_at", "priority", "causes_downtime"
)


class RequestUpdate(StrictModel):
    """``PATCH /api/requests/{id}``: изменить открытую заявку.

    Переданные поля заменяют текущие (``cargo`` — целиком), непереданные остаются. ``null`` допустим только
    у ``recipient_unit``, ``reason``, ``downtime_rate_rub_per_min``. Результат проверяется по правилам
    ``RequestCreate``. ``expected_version`` не совпала с текущей — 409 ``version_conflict``.
    """

    expected_version: Version
    origin_id: Id | None = None
    destination_id: Id | None = None
    recipient_unit: OptionalText = None
    cargo: RequestCargo | None = None
    ready_at: ScenarioDateTime | None = None
    deadline_at: ScenarioDateTime | None = None
    priority: RequestPriority | None = None
    reason: OptionalText = None
    causes_downtime: bool | None = None
    downtime_rate_rub_per_min: DowntimeRate | None = None

    @field_validator(*_NOT_NULLABLE_UPDATE_FIELDS)
    @classmethod
    def _not_null(cls, v: Any) -> Any:
        if v is None:
            raise ValueError("Поле не может быть пустым; чтобы не менять значение, не передавайте его")
        return v


class RequestCancel(StrictModel):
    """``POST /api/requests/{id}/cancel``: отменить открытую заявку (запись сохраняется)."""

    expected_version: Version


class Request(StrictModel):
    """Заявка очереди: запрос на доставку одного груза из точки в точку.

    ``created_at`` — по часам сценария; ``updated_at`` — настенное время последнего изменения, со смещением
    ``+09:00``. ``plan_id``, ``plan_direction`` — активная связь с планом (назначена, в пути, доставлена);
    ``null`` — заявка не в плане. ``version`` растёт при каждом изменении записи.
    """

    id: IntId
    version: Version
    origin_id: Id
    destination_id: Id
    recipient_unit: str | None
    cargo: RequestCargo
    created_at: ScenarioDateTime
    ready_at: ScenarioDateTime
    deadline_at: ScenarioDateTime
    priority: RequestPriority
    reason: str | None
    causes_downtime: bool
    downtime_rate_rub_per_min: DowntimeRate | None
    state: RequestState
    plan_id: IntId | None
    plan_direction: CargoDirection | None
    linked_forward_request_id: IntId | None = Field(description="Ручная обратная заявка: прямая заявка её плана")
    source_order_id: Id | None = Field(description="Расчёт, из которого создана заявка (P1, §15.10)")
    incident_id: IntId | None = Field(
        default=None,
        description="Сообщение о происшествии, из которого создана заявка (§17.4); у снимков старых планов — null",
    )
    provenance: Provenance
    updated_at: ScenarioDateTime


class RequestRow(Request):
    """Строка очереди: заявка + остаток до срока по часам сценария."""

    deadline_delta_s: float | None = Field(
        description="deadline_at − часы сценария; < 0 — «Просрочена на …»; null для «В пути», «Доставлена», «Отменена»"
    )


class RequestQueue(StrictModel):
    """Ответ ``GET /api/requests``: упорядоченные строки, часы, по которым посчитаны отметки срока,
    и число показанных открытых заявок по точкам (отправитель или получатель; есть все точки справочника)."""

    clock: Clock
    items: list[RequestRow]
    open_count_by_point: dict[str, int]


# ---------------------------------------------------------------------------
# Планы рейсов (ARCHITECTURE §15.4–15.6)
# ---------------------------------------------------------------------------


class RequestRef(StrictModel):
    """Ссылка на заявку с ожидаемой версией."""

    id: IntId
    version: Version


class ReturnChoiceEmpty(StrictModel):
    """Порожний возврат."""

    kind: Literal["empty"]


class ReturnChoiceRequest(StrictModel):
    """Обратный груз — существующая открытая заявка Б → А."""

    kind: Literal["request"]
    id: IntId
    version: Version


class ReturnChoiceManual(StrictModel):
    """Обратный груз введён вручную; при подтверждении создаётся связанная заявка Б → А."""

    kind: Literal["manual"]
    request: ManualReturn


ReturnChoice = Annotated[ReturnChoiceEmpty | ReturnChoiceRequest | ReturnChoiceManual, Field(discriminator="kind")]


class PlanSelection(StrictModel):
    """Выбор для предпросмотра плана. ``start_at = null`` — часы сценария."""

    forward: RequestRef
    return_choice: ReturnChoice
    mode: Mode
    start_at: ScenarioDateTime | None
    scenario: ScenarioParams


class PlanVariantSummary(StrictModel):
    """Сводка варианта для выбранного транспорта; все моменты абсолютные (старт плана + секунды расчёта).

    Строится только при статусе «проходит». У порожнего варианта ``return_delivered_at``, ``return_late_s`` —
    ``null`` («Пробы остаются на площадке»).
    """

    cycles_count: int = Field(ge=1)
    forward_delivered_at: ScenarioDateTime = Field(description="Передача последнего места прямого груза")
    forward_late_s: NonNegative = Field(description="Опоздание прямого груза; 0 — в срок")
    return_wait_s: NonNegative = Field(description="Сумма ожиданий обратного груза; 0 — без ожидания")
    return_wait_from_at: ScenarioDateTime | None = Field(description="Начало первого ожидания обратного груза")
    return_wait_to_at: ScenarioDateTime | None
    site_departure_at: ScenarioDateTime = Field(
        description="Отправление с площадки в первом цикле (после ожидания и погрузки, если они есть)"
    )
    return_delivered_at: ScenarioDateTime | None = Field(description="Передача последнего места обратного груза")
    return_late_s: NonNegative | None
    vehicle_free_at: ScenarioDateTime = Field(description="Конец последнего цикла, включая обслуживание")
    cost_total_rub: float | None
    downtime: Downtime
    total_with_downtime_rub: float | None


class PlanVariant(StrictModel):
    """Вариант плана: полный расчёт трёх видов транспорта и сводка выбранного транспорта
    (``null``, если он не проходит проверку)."""

    kind: PlanVariantKind
    result: CalculationResult
    summary: PlanVariantSummary | None


class PlanVariants(StrictModel):
    """``with_return = null`` — выбран порожний возврат."""

    empty: PlanVariant
    with_return: PlanVariant | None


class PlanComparison(StrictModel):
    """«С грузом» минус «порожний», со знаком. ``null`` у поля — не считается (неизвестна стоимость и т. п.)."""

    cost_diff_rub: float | None
    occupancy_diff_s: float | None = Field(description="Разница времени освобождения транспорта")
    forward_delivery_diff_s: float | None = Field(description="Разница передачи последнего места прямого груза")


class PlanLateness(StrictModel):
    """Опоздание заявки плана. ``request_id = null`` — ручной обратный груз (заявки ещё нет)."""

    direction: CargoDirection
    request_id: IntId | None
    late_s: Positive


class PlanConfirmability(StrictModel):
    """Можно ли подтвердить выбранный вариант. ``blockers`` — причины fail / insufficient_data и ограничения
    плана (``plan_origin_not_base``). Опоздание не блокирует, но требует согласия."""

    allowed: bool
    blockers: list[Finding]
    lateness: list[PlanLateness]
    requires_lateness_acceptance: bool


class ReturnCandidate(StrictModel):
    """Встречная открытая заявка Б → А и вердикт варианта «с грузом» для выбранного транспорта.

    ``restricted`` — транспорт с грузом не проходит проверку (``reasons`` — причины); ``late`` — проходит, но
    обратный груз опаздывает или прямой опаздывает сильнее, чем при порожнем возврате; ``on_time`` — остальное.
    Моменты и длительности — ``null`` при ``restricted``; разницы — к порожнему варианту, ``null``, если не считаются.
    """

    request: RequestRow
    verdict: CandidateVerdict
    reasons: list[Finding]
    pickup_at: ScenarioDateTime | None = Field(description="Начало первой погрузки")
    wait_s: NonNegative | None
    delivered_at: ScenarioDateTime | None = Field(description="Передача последнего места на базе")
    late_s: NonNegative | None
    cost_diff_rub: float | None
    occupancy_diff_s: float | None


class ReturnCandidatesRequest(StrictModel):
    """``POST /api/requests/{id}/return-candidates``: условия подбора. ``start_at = null`` — часы сценария."""

    mode: Mode
    start_at: ScenarioDateTime | None
    scenario: ScenarioParams


class ReturnCandidates(StrictModel):
    """Ответ подбора обратного груза: кандидаты в порядке on_time → late → restricted, внутри — порядок очереди.

    ``plan_blockers`` — причины, по которым план с этой прямой заявкой недоступен вообще (например,
    ``plan_origin_not_base``, D21); тогда ``items`` пуст.
    """

    forward: RequestRow
    mode: Mode
    vehicle_id: Id
    start_at: ScenarioDateTime
    plan_blockers: list[Finding]
    items: list[ReturnCandidate]


class PlanPreview(StrictModel):
    """Ответ ``POST /api/plans/preview``; ничего не резервирует.

    ``selection.start_at`` заполнен сервером. ``return_request`` — выбранная заявка-кандидат; ``null`` при
    порожнем возврате и при ручном вводе (ручной груз — в ``selection.return_choice.request``).
    ``confirm`` — для выбранного ``return_choice``. ``fingerprint`` — SHA-256 канонического JSON (§15.6).
    """

    selection: PlanSelection
    vehicle_id: Id
    forward: Request
    return_request: Request | None
    variants: PlanVariants
    comparison: PlanComparison | None
    candidates: list[ReturnCandidate]
    confirm: PlanConfirmability
    fingerprint: str
    formula_version: str


class PlanConfirm(PlanSelection):
    """``POST /api/plans``: тот же выбор + согласие с опозданием + ключ подтверждения + отпечаток предпросмотра."""

    accept_lateness: bool = False
    idempotency_key: str = Field(min_length=8, max_length=64, description="Один ключ на содержимое выбора")
    fingerprint: str = Field(min_length=1, max_length=128)


class PlanSummary(StrictModel):
    """Строка списка планов. ``created_at``, ``updated_at`` — настенное время со смещением ``+09:00``."""

    id: IntId
    status: PlanStatus
    mode: Mode
    vehicle_id: Id
    start_at: ScenarioDateTime
    chosen: PlanVariantKind
    forward: Request
    return_request: Request | None
    cost_total_rub: float | None
    vehicle_free_at: ScenarioDateTime | None
    drone_route: DroneRouteRecord | None = Field(
        default=None, description="Маршрут дрона, по которому посчитан план; null — план не дроном"
    )
    simulation: SimulationSummary | None
    created_at: ScenarioDateTime
    updated_at: ScenarioDateTime


class PlanDetail(PlanSummary):
    """Сохранённый план: сводка + снимок предпросмотра на момент подтверждения."""

    preview: PlanPreview
    lateness_accepted: bool
    cancelled_at: ScenarioDateTime | None


class PlanSimulationCreate(StrictModel):
    """``POST /api/plans/{id}/simulation``: создать симуляцию плана (одна на план)."""

    speedup: SimulationSpeedup = 120


# ---------------------------------------------------------------------------
# Симуляция (ARCHITECTURE §10)
# ---------------------------------------------------------------------------


class SimulationCreate(StrictModel):
    """``POST /api/orders/{id}/simulation``. 409, если дрон в сценарии не проходит проверку."""

    scenario_id: Id
    speedup: SimulationSpeedup = 120


class SimulationControlRequest(StrictModel):
    """Необязательное тело ``start``/``resume``/``restart``: сменить ускорение."""

    speedup: SimulationSpeedup | None = None


class SimulationConnectionRequest(StrictModel):
    state: LinkState


class SimulationClock(StrictModel):
    """Время симуляции. ``model_time_s`` — модельные секунды от момента планирования (истинное время модели,
    идёт и при потере связи, стоит на паузе); ``server_time`` — настенное время ответа (UTC)."""

    model_time_s: NonNegative
    model_end_s: NonNegative = Field(description="completed_s транспорта симуляции — конец симуляции")
    speedup: SimulationSpeedup
    server_time: datetime


class SimulationLink(StrictModel):
    """Связь — отдельно от состояния рейса."""

    state: LinkState
    changed_at: datetime | None = Field(description="Настенное время последней смены состояния связи")
    lost_at_model_s: NonNegative | None = Field(description="Модельное время потери связи; null при online")


class Telemetry(StrictModel):
    """Последняя ПОЛУЧЕННАЯ телеметрия (модельная, не реальный полёт).

    При потере связи — снимок на момент потери, ``stale = true``.
    """

    received_at: datetime = Field(description="Настенное время получения")
    model_time_s: NonNegative = Field(description="Модельное время снимка")
    age_s: NonNegative = Field(description="Настенные секунды с момента получения до server_time")
    stale: bool
    position: LonLat
    flight_status: FlightStatus
    cycle_index: int | None = Field(ge=1)
    phase: PhaseKind | None
    phase_progress: Fraction | None
    route_fraction: Fraction | None = Field(
        description="Доля пути по route_geometry от пункта отправления; null вне движения"
    )
    forward_cargo: ForwardCargoStatus
    return_cargo: ReturnCargoStatus
    forward_delivered_units: int = Field(ge=0, description="Передано частей прямого груза (делимый груз — части по весу)")
    return_handed_over_kg: NonNegative
    forward_delivered_kg: NonNegative | None = Field(
        description="Передано прямого груза, кг; null — состояние сохранено до появления поля"
    )


class PlannedPosition(StrictModel):
    """Расчётное положение по плану полёта на текущее модельное время — вычисление, НЕ телеметрия.
    Заполняется при потере связи."""

    model_time_s: NonNegative
    position: LonLat
    flight_status: FlightStatus
    cycle_index: int | None = Field(ge=1)
    phase: PhaseKind | None
    route_fraction: Fraction | None


class SimEvent(StrictModel):
    """Событие журнала. ``late = true`` — получено с опозданием (возникло при потерянной связи)."""

    seq: int = Field(ge=1)
    wall_time: datetime = Field(description="Настенное время возникновения")
    model_time_s: NonNegative
    type: SimEventType
    message: str
    payload: dict[str, Any]
    late: bool


class SimulationRequestState(StrictModel):
    """Состояние заявки плана в симуляции (§15.7): меняется по видимым событиям."""

    id: IntId
    direction: CargoDirection
    state: RequestState


class SimulationView(StrictModel):
    """Отображаемое состояние симуляции (``GET /api/simulations/{id}`` и ответы управления).

    Источник — либо сценарий расчёта (``order_id``, ``scenario_id``; транспорт — дрон), либо подтверждённый
    план (``plan_id``; транспорт плана). ``route_geometry`` — линия, по которой движется маркер: воздушный
    маршрут для дрона и вертолёта, дорожный — для автомобиля. ``start_at`` — старт плана (момент события =
    ``start_at + model_time_s``); у симуляции расчёта — ``null``. ``requests`` — заявки плана с текущими
    состояниями; у симуляции расчёта — пустой список. ``events`` — только видимые события, по возрастанию ``seq``.
    """

    id: Id
    order_id: Id | None
    scenario_id: Id | None
    plan_id: IntId | None
    mode: Mode
    vehicle_id: Id
    status: SimulationRunStatus
    clock: SimulationClock
    link: SimulationLink
    telemetry: Telemetry
    planned: PlannedPosition | None
    air_route: AirRoute
    route_geometry: LineString
    start_at: ScenarioDateTime | None
    cycles_count: int = Field(ge=1)
    requests: list[SimulationRequestState]
    events: list[SimEvent]
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Служебное
# ---------------------------------------------------------------------------


class Health(StrictModel):
    status: Literal["ok"]
    app_version: str
    formula_version: str
    server_time: datetime


class ErrorField(StrictModel):
    path: str = Field(description="Путь поля через точку, например forward.weight_kg")
    message: str


class ErrorBody(StrictModel):
    code: ErrorCode
    message: str
    fields: list[ErrorField]


class ErrorResponse(StrictModel):
    """Единый формат ошибок API, сообщения по-русски."""

    error: ErrorBody


# ---------------------------------------------------------------------------
# Аналитика полётов (ARCHITECTURE §16)
# ---------------------------------------------------------------------------

FlightSource = Literal["plan_simulation", "synthetic_archive"]
"""Откуда рейс: симуляция подтверждённого плана или синтетический демо-архив. Оба — симуляция, не реальный полёт."""
FlightOutcome = Literal["success", "late", "failed", "in_flight"]
"""Успешный · С опозданием · Неуспешный · В пути (§16.2)."""
CargoOutcome = Literal["delivered_on_time", "delivered_late", "partial", "not_delivered", "in_transit"]
"""Итог груза в рейсе: доставлен в срок, с опозданием, частично, не доставлен, ещё в пути."""
AnalyticsCargoCategory = Literal["emergency_part", "planned_part", "consumable", "sample", "other"]
"""Категории диаграммы (§16.3): аварийные детали, плановые запчасти, расходники, пробы, другие грузы."""
FlightEventType = Literal[
    "simulation_started",
    "simulation_paused",
    "simulation_resumed",
    "simulation_restarted",
    "simulation_stopped",
    "cycle_started",
    "phase_started",
    "forward_delivered",
    "return_loaded",
    "return_handed_over",
    "comm_zone_entered",
    "comm_zone_exited",
    "flight_completed",
    "link_lost",
    "link_restored",
    # только у записей демо-архива
    "departure_delayed",  # вылет задержан (погода), всё дальнейшее сдвинуто
    "flight_aborted",  # рейс прерван, транспорт возвращается на базу
    "returned_to_base",  # возврат на базу после прерывания
    "return_not_loaded",  # обратный груз не передан на площадке
]


class FlightEvent(StrictModel):
    """Событие истории рейса. ``at`` — момент сценария (старт плана + модельное время).
    ``late = true`` — событие получено с опозданием (возникло при потерянной связи).
    ``position`` — у ``link_lost``: последнее известное положение; иначе ``null``."""

    seq: int = Field(ge=1)
    at: ScenarioDateTime
    type: FlightEventType
    message: str
    late: bool
    position: LonLat | None


class FlightLink(StrictModel):
    """Связь в рейсе. При ``lost`` — последнее известное положение и момент последнего обновления, если они есть."""

    state: LinkState
    lost_count: int = Field(ge=0, description="Сколько раз связь терялась за рейс")
    last_position: LonLat | None
    last_update_at: ScenarioDateTime | None


class CarComparison(StrictModel):
    """Модельное сравнение с автомобилем при тех же заявке и условиях: один вызов ядра, снимок на момент плана.

    ``*_delivery_s`` — от старта рейса до передачи последнего места прямого груза. ``null`` — нет данных.
    """

    drone_status: VehicleStatus
    car_status: VehicleStatus
    car_reasons: list[str] = Field(description="Причины, по которым автомобиль не проходит проверку модели")
    drone_planned_delivery_s: NonNegative | None
    drone_cost_rub: float | None = Field(description="Модельная стоимость перевозки дроном")
    car_delivery_s: NonNegative | None
    car_cost_rub: float | None
    car_downtime_loss_rub: NonNegative | None
    car_total_with_downtime_rub: float | None
    downtime_applies: bool
    downtime_rate_rub_per_min: NonNegative | None


class FlightCargoRecord(StrictModel):
    """Груз заявки в рейсе: что было запланировано в этом рейсе и что фактически передано получателю.

    ``order_units``, ``order_weight_kg`` — весь заказ (заявка); в рейсе может ехать его часть. ``request_id`` —
    заявка очереди (рейсы планов); у демо-архива ``null``, номер — в ``request_ref``.
    """

    request_ref: str
    request_id: IntId | None
    direction: CargoDirection
    name: str
    kind: CargoKind
    priority: RequestPriority
    recipient_unit: str | None
    order_units: int = Field(ge=1)
    order_weight_kg: Positive
    deadline_at: ScenarioDateTime
    causes_downtime: bool
    downtime_rate_rub_per_min: NonNegative | None
    units_planned: int = Field(ge=1)
    weight_planned_kg: Positive
    planned_delivery_at: ScenarioDateTime | None
    units_delivered: int = Field(ge=0)
    delivered_at: ScenarioDateTime | None = Field(description="Передача последнего места этого рейса; null — не передано")


class FlightRecord(StrictModel):
    """Сохранённые факты рейса: даты, точки, грузы с заявками, события, связь, снимок сравнения с автомобилем.

    Итоговый статус из этих фактов выводит ``domain/analytics.py``; у демо-архива он ещё и записан в ``stored_outcome``
    и сверяется тестами. ``ended_at = null`` — рейс не завершён.
    """

    id: Id
    code: str
    source: FlightSource
    plan_id: IntId | None
    vehicle_id: Id
    departure_at: ScenarioDateTime
    origin_id: Id
    destination_id: Id
    cargo: list[FlightCargoRecord]
    planned_end_at: ScenarioDateTime | None
    ended_at: ScenarioDateTime | None
    ended_early: bool
    end_note: str | None
    simulation_status: SimulationRunStatus | None
    link: FlightLink
    events: list[FlightEvent]
    route_geometry: LineString | None
    car_comparison: CarComparison | None
    stored_outcome: FlightOutcome | None = Field(description="Итог, записанный при создании записи архива")


class FlightCargo(FlightCargoRecord):
    """Груз рейса с итогом: категория диаграммы, итог в рейсе, опоздание к сроку заявки."""

    category: AnalyticsCargoCategory
    outcome: CargoOutcome
    late_s: NonNegative | None = Field(description="Опоздание последнего переданного места; null — не передано")


class FlightRow(StrictModel):
    """Строка истории рейсов."""

    id: Id
    code: str
    source: FlightSource
    source_label: str
    plan_id: IntId | None
    vehicle_id: Id
    vehicle_name: str
    departure_at: ScenarioDateTime
    origin_id: Id
    origin_name: str
    destination_id: Id
    destination_name: str
    forward: list[FlightCargo]
    return_cargo: list[FlightCargo] = Field(description="Обратный груз; пусто — не планировался")
    outcome: FlightOutcome
    outcome_reason: str
    delivered_at: ScenarioDateTime | None = Field(description="Фактическая передача прямого груза; null — нет данных")
    ended_at: ScenarioDateTime | None
    link: FlightLink


class FlightEffect(StrictModel):
    """Модельный эффект аварийной доставки рейса по сравнению с автомобилем (§16.5)."""

    request_ref: str
    included: bool
    missing: list[str] = Field(description="Каких сведений не хватает для сравнения")
    drone_wait_s: NonNegative | None = Field(description="Фактическое ожидание детали: старт рейса → передача")
    car_wait_s: NonNegative | None
    waiting_saved_s: float | None
    drone_total_rub: float | None = Field(description="Перевозка дроном (модель) + простой по фактическому ожиданию")
    car_total_rub: float | None
    total_saving_rub: float | None = Field(description="Автомобиль минус дрон; > 0 — дрон дешевле")


class FlightDetail(FlightRow):
    """Подробности рейса: все грузы, плановое и фактическое время, события, линия маршрута, эффект."""

    planned_end_at: ScenarioDateTime | None
    ended_early: bool
    end_note: str | None
    simulation_status: SimulationRunStatus | None
    events: list[FlightEvent]
    route_geometry: LineString | None
    effects: list[FlightEffect]


AnalyticsPeriodKind = Literal["last_days", "dates"]


class AnalyticsPeriod(StrictModel):
    """Период отчёта: ``[from_at, to_at]`` по дате отправления.

    ``last_days`` — последние ``days`` суток до часов сценария; ``dates`` — календарные даты ``from_date``…``to_date``
    по местному времени (+09:00), конец не позже часов сценария.
    """

    kind: AnalyticsPeriodKind
    from_at: ScenarioDateTime
    to_at: ScenarioDateTime
    from_date: date = Field(description="Дата начала периода по местному времени")
    to_date: date = Field(description="Дата конца периода по местному времени")
    days: int = Field(ge=1, description="Длина периода: суток (last_days) или календарных дней (dates)")
    earliest_date: date | None = Field(description="Дата самого раннего рейса до часов сценария; null — рейсов нет")
    clock: Clock
    note: str


class AnalyticsSummary(StrictModel):
    """Сводные показатели. Доли — ``null``, если знаменатель равен нулю (процент не считается)."""

    flights_sent: int = Field(ge=0)
    flights_finished: int = Field(ge=0)
    flights_in_flight: int = Field(ge=0)
    flights_success: int = Field(ge=0)
    flights_late: int = Field(ge=0)
    flights_failed: int = Field(ge=0)
    flights_delivered: int = Field(ge=0, description="Успешные + с опозданием")
    flights_delivered_share: Fraction | None = Field(description="flights_delivered / flights_finished")
    orders_delivered: int = Field(ge=0)
    orders_on_time: int = Field(ge=0)
    orders_on_time_share: Fraction | None
    returns_finished: int = Field(ge=0, description="Завершённые рейсы — каждый закончился возвратом на базу")
    returns_with_cargo: int = Field(ge=0, description="Из них с переданным на базе обратным грузом")
    returns_with_cargo_share: Fraction | None
    delivered_weight_kg: NonNegative = Field(description="Все места, переданные получателям в рейсах периода")


class OutcomeCount(StrictModel):
    """Итог рейсов периода для круговой диаграммы. ``share`` — доля от отправленных; ``null``, если рейсов нет."""

    outcome: FlightOutcome
    label: str
    flights_count: int = Field(ge=0)
    share: float | None


class CargoCategoryCount(StrictModel):
    category: AnalyticsCargoCategory
    label: str
    orders_count: int = Field(ge=0)


class EmergencyEffect(StrictModel):
    """Модельный эффект срочных (аварийных) доставок за период. ``null`` у сумм — сравнивать нечего."""

    candidates_count: int = Field(ge=0, description="Аварийные заказы, доставленные дроном за период")
    orders_count: int = Field(ge=0, description="Вошли в сравнение")
    waiting_saved_s: float | None
    total_saving_rub: float | None
    items: list[FlightEffect]
    missing: list[str]
    note: str


class AnalyticsReport(StrictModel):
    """``GET /api/analytics``: все блоки раздела по одному периоду."""

    period: AnalyticsPeriod
    summary: AnalyticsSummary
    outcome_chart: list[OutcomeCount] = Field(description="Рейсы периода по итогам — все четыре итога, в том числе нулевые")
    cargo_chart: list[CargoCategoryCount]
    effect: EmergencyEffect
    flights: list[FlightRow] = Field(description="Рейсы дронов периода, новые сверху")
    later_flights_count: int = Field(ge=0, description="Рейсы с отправлением позже часов сценария — в период не входят")


# ---------------------------------------------------------------------------
# Помощник DeepSeek: модельные сценарии, оценка по набору, сообщения о происшествии (ARCHITECTURE §17)
# ---------------------------------------------------------------------------

AiCallStatus = Literal["not_configured", "unavailable", "timeout", "invalid_response"]
"""Почему вызов модели не дал результата: нет настроек или ключа · сервис недоступен · истекло время · некорректный ответ."""


class AiCallError(StrictModel):
    """Ошибка вызова модели — для показа пользователю. Ключ провайдера и тело запроса сюда не попадают."""

    status: AiCallStatus
    message: str
    at: datetime


class AiProviderInfo(StrictModel):
    """``GET /api/ai/status``: настроена ли модель. Ключ никогда не возвращается — только факт его наличия."""

    configured: bool
    missing: list[str] = Field(description="Имена незаданных переменных окружения")
    model: str | None
    provider_host: str | None = Field(description="Хост API провайдера, которому уходят данные запроса")
    timeout_s: float
    response_format: Literal["json_object", "none"]
    note: str


class ScenarioDrone(StrictModel):
    """Модельные характеристики дрона, по которым посчитан сценарий (копия справочника на момент генерации)."""

    id: Id
    name: Name
    payload_kg: Positive
    speed_kmh: Positive
    range_km: Positive
    reserve_factor: Annotated[float, Field(gt=0, le=1)]


class ScenarioConditions(StrictModel):
    """Условия, при которых модельный сценарий посчитан ядром."""

    formula_version: str
    infrastructure: Infrastructure
    cargo_units: int = Field(ge=1)
    ready_after_s: NonNegative
    road_route: Literal["not_used"] = Field(description="Автомобиль в сценарии не рассчитывается")
    note: str


class ModelScenarioRecord(StrictModel):
    """Модельный сценарий доставки дроном: вход и результат расчётного ядра. Не история фактических полётов.

    Показатели — только при ``status = pass`` (как в ядре); ``model_usable_range_m`` есть всегда, когда
    дальность вычислима (дальность × запас × погодный коэффициент).
    """

    id: Id
    provenance: Provenance
    synthetic: Literal[True]
    drone: ScenarioDrone
    route_distance_m: Positive
    cargo_weight_kg: Positive
    weather: Weather
    status: VehicleStatus
    finding_codes: list[str]
    model_delivery_duration_s: NonNegative | None = Field(description="От начала подготовки до передачи груза")
    model_cycle_duration_s: NonNegative | None = Field(description="Полный цикл до готовности дрона к новому рейсу")
    model_cost_rub: NonNegative | None
    model_usable_range_m: NonNegative | None = Field(description="Доступная дальность на одном заряде при условиях сценария")
    conditions: ScenarioConditions


class TeamCostRecord(StrictModel):
    """Запись синтетического набора команды (``team_delivery_costs_synthetic.json``) — без изменений, кроме единиц.

    В наборе только вид транспорта, расстояние и стоимость: веса, погоды и длительности нет.
    """

    id: Id = Field(description="team-costs#<номер записи в файле, с 1>")
    provenance: Provenance
    synthetic: Literal[True]
    transport_type: str
    drone_id: Id = Field(description="Дрон справочника, которому соответствует класс аппарата")
    distance_m: Positive
    cost_rub: NonNegative


class ScenarioDatasetInfo(StrictModel):
    """Сведения о наборе модельных сценариев (``GET /api/ai/dataset``)."""

    version: str
    seed: int
    generated_by: str
    description: str
    records_count: int = Field(ge=0)
    team_records_count: int = Field(ge=0)
    drones: list[Id]
    weather_presets: list[WeatherPresetId]
    distance_min_m: NonNegative
    distance_max_m: NonNegative
    weight_min_kg: NonNegative
    weight_max_kg: NonNegative
    provenance: Provenance


class EstimateMatch(StrictModel):
    """Найденная запись и чем она отличается от текущей заявки."""

    record_id: Id
    kind: Literal["model_scenario", "team_cost"]
    score: NonNegative = Field(description="Расстояние по признакам: меньше — ближе")
    distance_delta_m: float
    weight_delta_kg: float | None = Field(description="null — в записи нет массы (набор команды)")
    same_weather: bool | None = Field(description="null — в записи нет погоды (набор команды)")


class EstimateAverages(StrictModel):
    """Средние по найденным записям. ``null`` — ни у одной записи нет значения."""

    cost_rub: NonNegative | None
    delivery_duration_s: NonNegative | None
    usable_range_m: NonNegative | None
    cost_per_km_rub: NonNegative | None
    records_with_values_count: int = Field(ge=0, description="Модельные сценарии с показателями (проходят проверку)")
    team_cost_rub: NonNegative | None = Field(description="Средняя стоимость найденных записей набора команды")


class EstimateRetrieval(StrictModel):
    """Прозрачный поиск похожих сценариев: признаки, найденные записи, средние, предупреждения о покрытии."""

    features: list[str] = Field(description="Какие признаки использованы для поиска")
    query_distance_m: NonNegative
    query_weight_kg: Positive
    query_drone_id: Id
    query_weather: Weather
    matches: list[EstimateMatch]
    records: list[ModelScenarioRecord]
    team_records: list[TeamCostRecord]
    count: int = Field(ge=0)
    averages: EstimateAverages
    out_of_range: bool
    few_matches: bool
    warnings: list[str]


class EstimateValues(StrictModel):
    """Числовая оценка: метры, секунды, рубли. ``null`` — нет данных или не прошла проверку."""

    cost_rub: NonNegative | None
    delivery_duration_s: NonNegative | None
    usable_range_m: NonNegative | None


class EstimateFlightCheck(StrictModel):
    """Существующая проверка рейса дрона ядром. Оценка модели её не отменяет."""

    drone_id: Id
    status: VehicleStatus
    findings: list[Finding] = Field(description="Причины fail / insufficient")
    formula_delivery_duration_s: NonNegative | None
    formula_cost_rub: float | None
    formula_usable_range_m: NonNegative | None
    message: str


class EstimateComparisonRow(StrictModel):
    """Строка сравнения транспорта: показатели по формуле или с оценкой DeepSeek для дрона."""

    mode: Mode
    source: Literal["formula", "deepseek_estimate"]
    status: VehicleStatus
    delivery_duration_s: NonNegative | None
    cost_rub: float | None
    downtime_min: int | None = Field(ge=0)
    downtime_loss_rub: NonNegative | None
    total_rub: float | None


class EstimateComparison(StrictModel):
    """Сравнение транспорта, где у дрона время и стоимость — из оценки DeepSeek; простой — по правилу §7.6."""

    rows: list[EstimateComparisonRow]
    downtime_applies: bool
    downtime_rate_rub_per_min: NonNegative | None
    recommendation_formula: Recommendation
    recommendation_with_estimate: Recommendation
    used_metrics: list[str] = Field(description="Какие показатели взяты из оценки, какие — из формулы")


AiEstimateStatus = Literal["ok", "partial", "rejected", "not_configured", "unavailable", "timeout", "invalid_response"]


class AiEstimateCreate(StrictModel):
    """``POST /api/ai/estimates``: оценка DeepSeek для входов свободного расчёта."""

    inputs: CalcInputs
    order_id: Id | None = Field(default=None, description="Сохранённый расчёт, к которому относится оценка")


class AiEstimate(StrictModel):
    """Оценка DeepSeek по набору модельных сценариев со снимком входа и проверкой ответа на сервере.

    ``estimate`` — значения, прошедшие проверку (тип, единицы, диапазон использованных записей, ссылки только
    на переданные записи); ``model_values`` — что ответила модель до проверки. Расстояние маршрута считает
    backend по той же геометрии, что на карте; модель его не меняет.
    """

    id: Id
    created_at: datetime
    status: AiEstimateStatus
    status_message: str
    model: str | None
    provider_host: str | None
    prompt_version: str
    formula_version: str
    dataset_version: str
    order_id: Id | None
    inputs: CalcInputs
    inputs_hash: str
    route_distance_m: NonNegative = Field(description="Длина маршрута дрона по геометрии карты (прямой или обход)")
    drone_route: DroneRouteChoice
    flight_check: EstimateFlightCheck
    retrieval: EstimateRetrieval
    sent_to_provider: list[str] = Field(description="Какие данные переданы провайдеру модели")
    model_values: EstimateValues | None
    estimate: EstimateValues
    used_record_ids: list[Id]
    explanation: str | None
    limitations: list[str]
    missing_data: list[str]
    validation_issues: list[str]
    usable_in_calculation: bool
    comparison: EstimateComparison | None
    error: AiCallError | None


# ── Сообщение о происшествии ────────────────────────────────────────────

IncidentStatus = Literal["needs_clarification", "converted"]
"""Требует уточнения · Заявка создана."""
IncidentProcessing = Literal["pending", "done", "failed"]
"""Ждёт обработки моделью · обработано · обработка не удалась (сообщение сохранено)."""
IncidentFieldSource = Literal["user_message", "model_suggestion", "human_confirmed", "derived"]
"""Из сообщения пользователя · предположение модели · подтверждено человеком · выведено сервером по правилу."""
IncidentMessageRole = Literal["user", "assistant", "system"]


class _IncidentFieldBase(StrictModel):
    source: IncidentFieldSource | None = Field(description="null — значения нет")
    evidence: str | None = Field(description="Цитата из сообщения пользователя, на которую опирается значение")
    note: str | None


class IncidentTextField(_IncidentFieldBase):
    value: str | None


class IncidentPointField(_IncidentFieldBase):
    value: Id | None


class IncidentNumberField(_IncidentFieldBase):
    value: NonNegative | None


class IncidentBoolField(_IncidentFieldBase):
    value: bool | None


class IncidentTimeField(_IncidentFieldBase):
    value: ScenarioDateTime | None
    assumed_date: bool = Field(description="Дата не названа и принята по часам сценария — проверьте её")


class IncidentCargoKindField(_IncidentFieldBase):
    value: CargoKind | None


class IncidentPriorityField(_IncidentFieldBase):
    value: RequestPriority | None


class IncidentFields(StrictModel):
    """Сведения, извлечённые из диалога. У каждого поля — значение, источник и цитата."""

    what_happened: IncidentTextField
    site_id: IncidentPointField = Field(description="Затронутая площадка — пункт назначения доставки")
    origin_id: IncidentPointField = Field(description="Пункт отправления")
    cargo_name: IncidentTextField
    cargo_kind: IncidentCargoKindField
    weight_kg: IncidentNumberField
    divisible: IncidentBoolField = Field(description="Можно ли везти груз частями за несколько рейсов")
    ready_at: IncidentTimeField
    deadline_at: IncidentTimeField
    priority: IncidentPriorityField
    causes_downtime: IncidentBoolField
    downtime_rate_rub_per_min: IncidentNumberField
    return_cargo: IncidentTextField = Field(description="Сведения об обратном грузе — справочно, заявку не создают")


class IncidentMissing(StrictModel):
    field: str
    label: str
    reason: str


class IncidentMessage(StrictModel):
    id: IntId
    role: IncidentMessageRole
    text: str
    created_at: ScenarioDateTime
    operation_id: str | None


class IncidentSummary(StrictModel):
    """Строка очереди: происшествие, которое ещё требует уточнения (или уже стало заявкой)."""

    id: IntId
    version: Version
    status: IncidentStatus
    processing: IncidentProcessing
    title: str
    site_id: Id | None
    cargo_name: str | None
    missing_count: int = Field(ge=0)
    request_id: IntId | None
    last_error: AiCallError | None
    created_at: ScenarioDateTime
    updated_at: ScenarioDateTime


class IncidentList(StrictModel):
    items: list[IncidentSummary]


class IncidentDetail(IncidentSummary):
    """Происшествие: история чата, извлечённые поля, недостающие сведения, связь с заявкой."""

    fields: IncidentFields
    missing: list[IncidentMissing]
    part_suggestions: list[str] = Field(description="Предположения модели о детали — не подтверждены")
    questions: list[str]
    messages: list[IncidentMessage]
    request: RequestRow | None
    model: str | None
    clock: Clock
    provider: AiProviderInfo


OperationId = Annotated[str, Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_.:-]+$")]


class IncidentCreate(StrictModel):
    """``POST /api/incidents``: первое сообщение. ``operation_id`` — ключ идемпотентности от клиента."""

    message: str = Field(min_length=1, max_length=2000)
    operation_id: OperationId


class IncidentMessageCreate(StrictModel):
    """``POST /api/incidents/{id}/messages``: ответ пользователя в том же происшествии."""

    message: str = Field(min_length=1, max_length=2000)
    operation_id: OperationId


class IncidentFieldsPatch(StrictModel):
    """Исправления человека: переданное поле получает источник «подтверждено человеком». ``null`` — стереть."""

    what_happened: OptionalText = None
    site_id: Id | None = None
    origin_id: Id | None = None
    cargo_name: Annotated[str, Field(max_length=120)] | None = None
    cargo_kind: CargoKind | None = None
    weight_kg: float | None = Field(default=None, gt=0, le=100_000)
    divisible: bool | None = None
    ready_at: ScenarioDateTime | None = None
    deadline_at: ScenarioDateTime | None = None
    priority: RequestPriority | None = None
    causes_downtime: bool | None = None
    downtime_rate_rub_per_min: DowntimeRate | None = None
    return_cargo: OptionalText = None


class IncidentFieldsUpdate(StrictModel):
    """``PATCH /api/incidents/{id}/fields``."""

    expected_version: Version
    fields: IncidentFieldsPatch
