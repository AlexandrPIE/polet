/**
 * Черновик свободного расчёта ↔ вход API (ARCHITECTURE §6, §13.2).
 *
 * - `buildCalcInputs(draft)` — проверка черновика как `CalcInputs` (zod). Неполный или неверный черновик
 *   не превращается в запрос: предварительный расчёт и «Рассчитать» не уходят.
 * - `completionPatch(draft, reference, air)` — чего не хватает черновику из справочника: погода сценария
 *   по умолчанию, инфраструктура точек (§5.4), пустые переопределения, груз по умолчанию; маршрут дрона —
 *   в обход зон без связи, если обход построен (`defaultDroneRoute`).
 *   Заполненное пользователем не трогает.
 * - `defaultInfrastructure` — площадки и зарядка из точек, связь — `default_connectivity` воздушного маршрута
 *   (правило §5.4 считает backend).
 * Формул расчёта здесь нет.
 */
import { z } from 'zod'
import type { Schema } from '@/api/client'
import type { OrderDraft } from '@/features/workspace/store'

export type CalcInputs = Schema<'CalcInputs'>
type Reference = Schema<'Reference'>
type AirRoute = Schema<'AirRoute'>
type Point = Schema<'Point'>
type Infrastructure = Schema<'Infrastructure'>
type ForwardCargoDraft = Schema<'ForwardCargoDraft'>
type ReturnCargoDraft = Schema<'ReturnCargoDraft'>
type VehicleOverrides = Schema<'VehicleOverrides'>

const tri = z.enum(['yes', 'no', 'unknown'])
const precipitation = z.enum(['none', 'light', 'heavy'])
const name = z.string().trim().min(1).max(120)
const tariffs = z.object({
  fixed_rub: z.number().min(0).nullable(),
  per_km_rub: z.number().min(0).nullable(),
  per_hour_rub: z.number().min(0).nullable(),
})
const override = z.object({ speed_kmh: z.number().gt(0).max(1000).nullable(), tariffs: tariffs.nullable() }).nullable()

const calcInputsSchema = z.object({
  origin_id: z.string().min(1),
  destination_id: z.string().min(1),
  forward: z.object({
    name,
    units: z.number().int().min(1).max(10_000),
    weight_kg: z.number().gt(0).max(100_000),
    divisible: z.boolean(),
    ready_after_min: z.number().min(0).max(10_080),
  }),
  return_cargo: z
    .object({
      name,
      units: z.number().int().min(1).max(10_000),
      weight_kg: z.number().gt(0).max(100_000),
      ready_after_min: z.number().min(0).max(10_080),
      divisible: z.boolean(),
    })
    .nullable(),
  deadline_h: z.number().gt(0).max(720),
  drone_id: z.string().min(1),
  weather: z.object({
    preset: z.enum(['favorable', 'cautious', 'adverse', 'custom']),
    temperature_c: z.number(),
    wind_ms: z.number().min(0),
    precipitation,
    visibility_m: z.number().min(0),
    factors: z.object({
      drone_speed: z.number().gt(0),
      drone_range: z.number().gt(0),
      car_speed: z.number().gt(0),
      helicopter_speed: z.number().gt(0),
    }),
  }),
  infrastructure: z.object({
    pad_origin: tri,
    pad_destination: tri,
    charging_base: tri,
    charging_site: tri,
    connectivity: z.enum(['full', 'partial', 'unknown']),
  }),
  vehicle_overrides: z.object({ drone: override, car: override, helicopter: override }),
  downtime_applies: z.boolean(),
  downtime_rate_rub_per_min: z.number().min(0).max(100_000_000).nullable(),
  drone_route: z.enum(['direct', 'detour']).nullish().transform((v) => v ?? 'direct'),
})

export type BuildResult =
  | { ok: true; inputs: CalcInputs }
  | {
      ok: false
      /** Пути незаполненных или неверных полей: `forward.weight_kg`. */
      issues: string[]
      /** Пункты совпадают. */
      samePoints: boolean
      /** Ещё не подставлены значения справочника (погода, инфраструктура). */
      awaitingReference: boolean
    }

/** Черновик → `CalcInputs`. Без простоя ставка не отправляется (`null`), как требует контракт. */
export function buildCalcInputs(draft: OrderDraft): BuildResult {
  const applies = draft.downtime_applies ?? null
  const candidate = {
    ...draft,
    return_cargo: draft.return_cargo ?? null,
    downtime_applies: applies,
    downtime_rate_rub_per_min: applies === false ? null : (draft.downtime_rate_rub_per_min ?? null),
  }
  const samePoints = Boolean(draft.origin_id && draft.destination_id && draft.origin_id === draft.destination_id)
  const parsed = calcInputsSchema.safeParse(candidate)
  if (parsed.success && !samePoints) return { ok: true, inputs: parsed.data as CalcInputs }
  const issues = parsed.success ? [] : [...new Set(parsed.error.issues.map((i) => i.path.join('.')))]
  const awaitingReference = !draft.weather || !draft.infrastructure || !draft.vehicle_overrides
  return { ok: false, issues, samePoints, awaitingReference }
}

export type DroneRouteChoice = NonNullable<OrderDraft['drone_route']>

/** Выбор по умолчанию: в обход, если прямой маршрут пересекает зону без связи и обход построен; иначе напрямую. */
export function defaultDroneRoute(air: Pick<AirRoute, 'detour'>): DroneRouteChoice {
  return air.detour ? 'detour' : 'direct'
}

/** Маршрут дрона по выбору: обход, если выбран и построен; иначе прямой (как `ResolvedParams.drone_air_route`). */
export function droneRouteOf(air: AirRoute, choice: DroneRouteChoice | null | undefined): AirRoute {
  return choice === 'detour' && air.detour ? air.detour : air
}

/**
 * Инфраструктура по справочнику для пары точек (§5.4). Связь — по ответу `GET /routes/air`:
 * `default_connectivity` выбранного маршрута дрона (в обход зон без связи — свой).
 */
export function defaultInfrastructure(
  origin: Point,
  destination: Point,
  air: AirRoute | null,
  droneRoute: DroneRouteChoice | null = null,
): Infrastructure | null {
  if (!air || air.origin_id !== origin.id || air.destination_id !== destination.id) return null
  return {
    pad_origin: origin.pad,
    pad_destination: destination.pad,
    charging_base: origin.charging,
    charging_site: destination.charging,
    connectivity: droneRouteOf(air, droneRoute).default_connectivity,
  }
}

/**
 * Смена маршрута дрона (клик по ветке на карте): новый выбор и, если связь в черновике была значением
 * по умолчанию прежнего маршрута, — связь по умолчанию нового. Связь, заданную пользователем, не трогает.
 */
export function droneRoutePatch(
  infrastructure: Infrastructure | null | undefined,
  air: AirRoute,
  from: DroneRouteChoice | null | undefined,
  to: DroneRouteChoice,
): Partial<OrderDraft> {
  const patch: Partial<OrderDraft> = { drone_route: to }
  const before = droneRouteOf(air, from).default_connectivity
  const after = droneRouteOf(air, to).default_connectivity
  if (infrastructure && infrastructure.connectivity === before && before !== after) {
    patch.infrastructure = { ...infrastructure, connectivity: after }
  }
  return patch
}

export const EMPTY_OVERRIDES: VehicleOverrides = { drone: null, car: null, helicopter: null }

export function defaultForward(reference: Reference): ForwardCargoDraft {
  const preset = reference.cargo_presets.find((p) => p.direction === 'forward')
  return { name: preset?.name ?? '', units: 1, weight_kg: null, divisible: true, ready_after_min: 0 }
}

export function defaultReturn(reference: Reference): ReturnCargoDraft {
  const preset = reference.cargo_presets.find((p) => p.direction === 'return')
  return { name: preset?.name ?? '', units: 1, weight_kg: null, ready_after_min: 0, divisible: false }
}

/**
 * Чего не хватает черновику: значения справочника. Возвращает только недостающее; пустой объект — всё на месте.
 * Поле, которое пользователь очистил (`null` внутри груза), не заполняется заново: только отсутствующие ключи.
 */
export function completionPatch(draft: OrderDraft, reference: Reference, air: AirRoute | null): Partial<OrderDraft> {
  const d = reference.defaults
  const patch: Partial<OrderDraft> = {}
  if (!draft.origin_id) patch.origin_id = d.origin_id
  if (!draft.destination_id) patch.destination_id = d.destination_id
  if (!draft.drone_id) patch.drone_id = d.drone_id
  if (draft.deadline_h === undefined) patch.deadline_h = d.deadline_h
  if (!draft.weather) {
    const preset = reference.weather_presets.find((p) => p.id === d.weather_preset) ?? reference.weather_presets[0]
    if (preset) patch.weather = { ...preset.weather, preset: preset.id }
  }
  if (!draft.vehicle_overrides) patch.vehicle_overrides = EMPTY_OVERRIDES
  if (!draft.forward) patch.forward = defaultForward(reference)
  else if (draft.forward.ready_after_min === undefined) patch.forward = { ...draft.forward, ready_after_min: 0 }
  if (draft.return_cargo === undefined) patch.return_cargo = null
  else if (draft.return_cargo && draft.return_cargo.ready_after_min === undefined)
    patch.return_cargo = { ...draft.return_cargo, ready_after_min: 0 }
  if (draft.downtime_applies === undefined || draft.downtime_applies === null) {
    patch.downtime_applies = true
    if (draft.downtime_rate_rub_per_min === undefined) patch.downtime_rate_rub_per_min = d.downtime_rate_rub_per_min
  }
  if (!draft.infrastructure) {
    const o = reference.points.find((p) => p.id === (patch.origin_id ?? draft.origin_id))
    const t = reference.points.find((p) => p.id === (patch.destination_id ?? draft.destination_id))
    // Маршрут дрона и связь заполняются вместе: без выбора — обход зон без связи, если он построен.
    const route = draft.drone_route ?? (air ? defaultDroneRoute(air) : null)
    const infra = o && t && o.id !== t.id ? defaultInfrastructure(o, t, air, route) : null
    if (infra) {
      patch.infrastructure = infra
      if (!draft.drone_route && route) patch.drone_route = route
    }
  }
  return patch
}
