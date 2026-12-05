"""Сборка ``ResolvedParams`` — единственного входа расчётного ядра (ARCHITECTURE §6, §15.4, D18).

Одна функция ``build_resolved`` для свободного расчёта и для планов рейса: точки, условия (``ScenarioParams``),
грузы плеч (``LegCargo``), признак и ставка простоя, маршруты → транспорт с применёнными переопределениями
и карта происхождения значений. Справочники и маршруты передаются явно, функция без ввода-вывода.

Рядом:

- ``routes_for`` — воздушный и дорожный маршрут пары точек (тот же сервис, что ``/routes/*``);
- ``check_refs`` / ``resolve_points`` — проверка ссылок на справочник (422 с путями полей);
- ``from_calc_inputs`` — тонкая обёртка для свободного расчёта (``CalcInputs``).

Пути ``provenance_map``: условия — относительно ``ScenarioParams`` (``weather.wind_ms``,
``infrastructure.charging_site``); транспорт — ``vehicles.<mode>.<поле>`` (``vehicles.drone.speed_kmh``,
``vehicles.drone.tariffs.per_km_rub``); грузы — ``forward.<поле LegCargo>``, ``return_cargo.<поле>``;
простой — ``downtime_applies``, ``downtime_rate_rub_per_min``; ``near_limit_ratio``.
"""

from collections.abc import Iterator, Mapping
from typing import Any

import httpx

from app import units
from app.api.errors import validation_error
from app.config import Settings
from app.data.reference import point_by_id, vehicle_by_id
from app.domain.air_route import build_air_route, default_connectivity, waypoints_for
from app.domain.models import (
    AirRoute,
    CalcInputs,
    DroneRouteChoice,
    ErrorField,
    Infrastructure,
    LegCargo,
    Mode,
    Point,
    Provenance,
    Reference,
    ResolvedParams,
    ResolvedVehicles,
    RoadRoute,
    ScenarioParams,
    Vehicle,
    VehicleOverride,
    Weather,
)
from app.services import routing

USER_INPUT = Provenance(kind="user_input", note="Значение введено пользователем")
USER_INPUT_OVERRIDE = Provenance(kind="user_input", note="Изменено пользователем относительно справочника")
_DERIVED_CONNECTIVITY = Provenance(
    kind="synthetic",
    source_id="polet-model",
    note="Связь на маршруте по модельным зонам без покрытия (правило §5.4)",
)

_VEHICLE_FIELDS = (
    "payload_kg", "speed_kmh", "range_km", "reserve_factor", "prep_min", "unload_min", "load_min", "handover_min",
    "service_min", "site_charge_min",
)
_TARIFF_FIELDS = ("fixed_rub", "per_km_rub", "per_hour_rub")
_WEATHER_LIMIT_FIELDS = ("wind_max_ms", "temp_min_c", "visibility_min_m", "precipitation_max")
_LEG_FIELDS = ("name", "units", "weight_kg", "divisible", "ready_s", "deadline_s")


# ---------------------------------------------------------------------------
# Проверка ссылок на справочник
# ---------------------------------------------------------------------------


def _path(prefix: str, name: str) -> str:
    return f"{prefix}.{name}" if prefix else name


def check_refs(
    reference: Reference, *, origin_id: str, destination_id: str, drone_id: str | None, prefix: str = ""
) -> None:
    """Неизвестные точки, совпадающие пункты, неизвестный дрон или не дрон → 422 с путями полей."""
    errors: list[ErrorField] = []
    if point_by_id(reference, origin_id) is None:
        errors.append(ErrorField(path=_path(prefix, "origin_id"), message=f"Неизвестный пункт отправления: {origin_id}"))
    if point_by_id(reference, destination_id) is None:
        errors.append(
            ErrorField(path=_path(prefix, "destination_id"), message=f"Неизвестный пункт назначения: {destination_id}")
        )
    elif origin_id == destination_id:
        errors.append(
            ErrorField(path=_path(prefix, "destination_id"), message="Пункты отправления и назначения должны различаться")
        )
    if drone_id is not None:
        vehicle = vehicle_by_id(reference, drone_id)
        if vehicle is None:
            errors.append(ErrorField(path=_path(prefix, "drone_id"), message=f"Неизвестный дрон: {drone_id}"))
        elif vehicle.mode != "drone":
            errors.append(ErrorField(path=_path(prefix, "drone_id"), message=f"{vehicle.name} — не дрон"))
    if errors:
        raise validation_error(errors)


def resolve_points(reference: Reference, origin_id: str, destination_id: str, prefix: str = "") -> tuple[Point, Point]:
    check_refs(reference, origin_id=origin_id, destination_id=destination_id, drone_id=None, prefix=prefix)
    origin = point_by_id(reference, origin_id)
    destination = point_by_id(reference, destination_id)
    assert origin is not None and destination is not None
    return origin, destination


# ---------------------------------------------------------------------------
# Маршруты
# ---------------------------------------------------------------------------


def air_route_for(reference: Reference, origin: Point, destination: Point) -> AirRoute:
    waypoints = waypoints_for(origin.id, destination.id, reference.defaults.air_waypoints)
    return build_air_route(origin, destination, reference.comm_zones, waypoints)


def routes_for(
    settings: Settings,
    reference: Reference,
    origin: Point,
    destination: Point,
    transport: httpx.BaseTransport | None = None,
) -> tuple[AirRoute, RoadRoute]:
    """Воздушный и дорожный маршрут пары точек. Сеть не нужна, если пара есть в кэше."""
    air = air_route_for(reference, origin, destination)
    road = routing.get_road_route(settings, origin, destination, transport=transport)
    return air, road


# ---------------------------------------------------------------------------
# Транспорт и происхождение
# ---------------------------------------------------------------------------


def _single(reference: Reference, mode: Mode) -> Vehicle:
    return next(v for v in reference.vehicles if v.mode == mode)


def apply_override(vehicle: Vehicle, override: VehicleOverride | None) -> Vehicle:
    """Скорость и/или тарифы пользователя поверх справочника. Погодные коэффициенты НЕ применяются (их применяет ядро)."""
    if override is None:
        return vehicle
    patch: dict[str, Any] = {}
    if override.speed_kmh is not None:
        patch["speed_kmh"] = override.speed_kmh
    if override.tariffs is not None:
        patch["tariffs"] = override.tariffs
    return vehicle.model_copy(update=patch) if patch else vehicle


def _vehicle_provenance(mode: Mode, base: Vehicle, applied: Vehicle) -> Iterator[tuple[str, Provenance]]:
    for name in _VEHICLE_FIELDS:
        same = getattr(base, name) == getattr(applied, name)
        yield f"vehicles.{mode}.{name}", base.provenance if same else USER_INPUT_OVERRIDE
    for name in _TARIFF_FIELDS:
        same = getattr(base.tariffs, name) == getattr(applied.tariffs, name)
        yield f"vehicles.{mode}.tariffs.{name}", base.tariffs_provenance if same else USER_INPUT_OVERRIDE
    if base.weather_limits is not None:
        for name in _WEATHER_LIMIT_FIELDS:
            yield f"vehicles.{mode}.weather_limits.{name}", base.provenance


def _flatten(prefix: str, data: Mapping[str, Any]) -> Iterator[tuple[str, Any]]:
    for key, value in data.items():
        path = f"{prefix}.{key}"
        if isinstance(value, Mapping):
            yield from _flatten(path, value)
        else:
            yield path, value


def _weather_provenance(reference: Reference, weather: Weather) -> Iterator[tuple[str, Provenance]]:
    """Значения, совпадающие с погодным сценарием справочника, — его происхождение; остальные — ``user_input``.

    Для ``preset = custom`` сравнение — с ближайшим сценарием (больше всего совпадающих значений).
    """
    values = dict(_flatten("weather", weather.model_dump(mode="json", exclude={"preset"})))
    presets = reference.weather_presets
    if weather.preset != "custom":
        candidates = [p for p in presets if p.id == weather.preset]
    else:
        candidates = list(presets)

    def matches(preset_values: dict[str, Any]) -> int:
        return sum(1 for k, v in values.items() if preset_values.get(k) == v)

    best = None
    best_values: dict[str, Any] = {}
    for preset in candidates:
        pv = dict(_flatten("weather", preset.weather.model_dump(mode="json", exclude={"preset"})))
        if best is None or matches(pv) > matches(best_values):
            best, best_values = preset, pv
    yield "weather.preset", best.provenance if best is not None and weather.preset != "custom" else USER_INPUT
    for path, value in values.items():
        same = best is not None and best_values.get(path) == value
        yield path, best.provenance if same and best is not None else USER_INPUT_OVERRIDE


def drone_route_of(air_route: AirRoute, choice: DroneRouteChoice) -> AirRoute:
    """Маршрут дрона по выбору: обход, если выбран и построен; иначе прямой (как ``ResolvedParams.drone_air_route``)."""
    return air_route.detour if choice == "detour" and air_route.detour is not None else air_route


def default_infrastructure(origin: Point, destination: Point, air_route: AirRoute) -> Infrastructure:
    """Инфраструктура по умолчанию (§5.5): площадки и зарядка — из точек, связь — по правилу §5.4.

    ``air_route`` — маршрут дрона (прямой или обход, см. :func:`drone_route_of`)."""
    return Infrastructure(
        pad_origin=origin.pad,
        pad_destination=destination.pad,
        charging_base=origin.charging,
        charging_site=destination.charging,
        connectivity=default_connectivity(origin, destination, air_route.comm_segments),
    )


def _infrastructure_provenance(
    infra: Infrastructure, origin: Point, destination: Point, air_route: AirRoute
) -> Iterator[tuple[str, Provenance]]:
    default = default_infrastructure(origin, destination, air_route)
    sources = {
        "pad_origin": origin.provenance,
        "pad_destination": destination.provenance,
        "charging_base": origin.provenance,
        "charging_site": destination.provenance,
        "connectivity": _DERIVED_CONNECTIVITY,
    }
    for name, source in sources.items():
        same = getattr(infra, name) == getattr(default, name)
        yield f"infrastructure.{name}", source if same else USER_INPUT_OVERRIDE


def _leg_provenance(prefix: str, provenance: Provenance) -> Iterator[tuple[str, Provenance]]:
    for name in _LEG_FIELDS:
        yield f"{prefix}.{name}", provenance


# ---------------------------------------------------------------------------
# Сборка
# ---------------------------------------------------------------------------


def build_resolved(
    reference: Reference,
    *,
    origin: Point,
    destination: Point,
    scenario: ScenarioParams,
    forward: LegCargo,
    return_cargo: LegCargo | None,
    downtime_applies: bool,
    downtime_rate_rub_per_min: float | None,
    air_route: AirRoute,
    road_route: RoadRoute,
    forward_provenance: Provenance = USER_INPUT,
    return_provenance: Provenance | None = None,
    downtime_provenance: Provenance | None = None,
    prefix: str = "",
) -> ResolvedParams:
    """Собрать вход ядра. Общая для свободного расчёта и плана рейса.

    - ``scenario.drone_id`` выбирает дрон; автомобиль и вертолёт — единственные в справочнике;
      ``scenario.vehicle_overrides`` применяются к копиям записей справочника;
    - ``forward_provenance`` / ``return_provenance`` — происхождение грузов (свободный расчёт — ``user_input``,
      план — происхождение заявки); ``return_provenance = None`` — как у прямого;
    - ``downtime_provenance = None`` — ставка, равная ставке по умолчанию из справочника, получает его
      происхождение (``synthetic``), иная — ``user_input``;
    - неизвестный дрон или не дрон → 422 у поля ``<prefix>.drone_id``.
    """
    check_refs(reference, origin_id=origin.id, destination_id=destination.id, drone_id=scenario.drone_id, prefix=prefix)
    drone_base = vehicle_by_id(reference, scenario.drone_id)
    assert drone_base is not None
    car_base = _single(reference, "car")
    heli_base = _single(reference, "helicopter")
    overrides = scenario.vehicle_overrides
    vehicles = ResolvedVehicles(
        drone=apply_override(drone_base, overrides.drone),
        car=apply_override(car_base, overrides.car),
        helicopter=apply_override(heli_base, overrides.helicopter),
    )

    provenance: dict[str, Provenance] = {}
    provenance["drone_id"] = USER_INPUT if scenario.drone_id != reference.defaults.drone_id else reference.defaults.provenance
    provenance.update(_weather_provenance(reference, scenario.weather))
    provenance.update(_infrastructure_provenance(
        scenario.infrastructure, origin, destination, drone_route_of(air_route, scenario.drone_route)
    ))
    for mode, base, applied in (
        ("drone", drone_base, vehicles.drone),
        ("car", car_base, vehicles.car),
        ("helicopter", heli_base, vehicles.helicopter),
    ):
        provenance.update(_vehicle_provenance(mode, base, applied))  # type: ignore[arg-type]
    provenance.update(_leg_provenance("forward", forward_provenance))
    if return_cargo is not None:
        provenance.update(_leg_provenance("return_cargo", return_provenance or forward_provenance))
    provenance["downtime_applies"] = forward_provenance
    if downtime_provenance is not None:
        provenance["downtime_rate_rub_per_min"] = downtime_provenance
    elif downtime_rate_rub_per_min is not None and downtime_rate_rub_per_min == reference.defaults.downtime_rate_rub_per_min:
        provenance["downtime_rate_rub_per_min"] = reference.defaults.provenance
    elif downtime_rate_rub_per_min is not None:
        provenance["downtime_rate_rub_per_min"] = USER_INPUT
    else:
        provenance["downtime_rate_rub_per_min"] = Provenance(
            kind="unknown", note="Ставка простоя неизвестна" if downtime_applies else "Простоя нет"
        )
    provenance["near_limit_ratio"] = reference.defaults.provenance

    return ResolvedParams(
        origin=origin,
        destination=destination,
        scenario=scenario,
        vehicles=vehicles,
        forward=forward,
        return_cargo=return_cargo,
        downtime_applies=downtime_applies,
        downtime_rate_rub_per_min=downtime_rate_rub_per_min,
        air_route=air_route,
        road_route=road_route,
        near_limit_ratio=reference.defaults.near_limit_ratio,
        provenance_map=provenance,
    )


# ---------------------------------------------------------------------------
# Свободный расчёт
# ---------------------------------------------------------------------------


def legs_from_calc_inputs(inputs: CalcInputs) -> tuple[LegCargo, LegCargo | None]:
    """Грузы свободного расчёта: ``ready_s = ready_after_min × 60``, у прямого ``deadline_s = deadline_h × 3600``,
    у обратного срока нет."""
    f = inputs.forward
    forward = LegCargo(
        request_id=None,
        name=f.name,
        units=f.units,
        weight_kg=f.weight_kg,
        divisible=f.divisible,
        ready_s=units.min_to_s(f.ready_after_min),
        deadline_s=units.h_to_s(inputs.deadline_h),
    )
    r = inputs.return_cargo
    back = None
    if r is not None:
        back = LegCargo(
            request_id=None,
            name=r.name,
            units=r.units,
            weight_kg=r.weight_kg,
            divisible=r.divisible,
            ready_s=units.min_to_s(r.ready_after_min),
            deadline_s=None,
        )
    return forward, back


_MISSING = object()


def _is_cargo_path(path: str) -> bool:
    """Пути, происхождение которых задаёт ``forward_provenance`` (а не сравнение со справочником)."""
    return path.startswith(("forward.", "return_cargo.")) or path == "downtime_applies"


def _value_at(resolved: ResolvedParams, path: str) -> Any:
    node: Any = resolved
    for part in path.split("."):
        if node is None or not hasattr(node, part):
            return _MISSING
        node = getattr(node, part)
    return node


def inherit_cargo_provenance(resolved: ResolvedParams, previous: ResolvedParams | None) -> ResolvedParams:
    """Происхождение грузов и признака простоя при пересчёте сохранённого сценария.

    Значение, равное значению прошлого расчёта (``previous``), сохраняет его метку (например, ``synthetic`` у
    демо-расчёта); изменённое или новое остаётся с меткой, которую дала сборка (``user_input``). Остальные пути
    (погода, инфраструктура, транспорт, ставка простоя) и так вычисляются сравнением со справочником.
    """
    if previous is None:
        return resolved
    updated = dict(resolved.provenance_map)
    for path in resolved.provenance_map:
        if not _is_cargo_path(path) or path not in previous.provenance_map:
            continue
        if _same_value(_value_at(resolved, path), _value_at(previous, path)):
            updated[path] = previous.provenance_map[path]
    return resolved.model_copy(update={"provenance_map": updated})


def _same_value(a: Any, b: Any) -> bool:
    """Равенство значений входа: числа — по значению (``6`` и ``6.0`` равны), остальное — тип и значение."""
    if a is _MISSING or b is _MISSING:
        return False

    def number(x: Any) -> bool:
        return isinstance(x, int | float) and not isinstance(x, bool)

    if number(a) and number(b):
        return bool(a == b)
    return type(a) is type(b) and bool(a == b)


def from_calc_inputs(
    settings: Settings,
    reference: Reference,
    inputs: CalcInputs,
    *,
    transport: httpx.BaseTransport | None = None,
    prefix: str = "",
    cargo_provenance: Provenance = USER_INPUT,
    previous: ResolvedParams | None = None,
) -> ResolvedParams:
    """``CalcInputs`` → ``ResolvedParams``: проверка ссылок (422 с путями ``<prefix>.<поле>``), маршруты, сборка.

    ``previous`` — вход прошлого расчёта того же сценария: неизменённые грузы сохраняют его происхождение
    (``inherit_cargo_provenance``).
    """
    check_refs(
        reference,
        origin_id=inputs.origin_id,
        destination_id=inputs.destination_id,
        drone_id=inputs.drone_id,
        prefix=prefix,
    )
    origin, destination = resolve_points(reference, inputs.origin_id, inputs.destination_id, prefix)
    air, road = routes_for(settings, reference, origin, destination, transport)
    forward, back = legs_from_calc_inputs(inputs)
    resolved = build_resolved(
        reference,
        origin=origin,
        destination=destination,
        scenario=inputs.scenario_params(),
        forward=forward,
        return_cargo=back,
        downtime_applies=inputs.downtime_applies,
        downtime_rate_rub_per_min=inputs.downtime_rate_rub_per_min,
        air_route=air,
        road_route=road,
        forward_provenance=cargo_provenance,
        prefix=prefix,
    )
    return inherit_cargo_provenance(resolved, previous)
