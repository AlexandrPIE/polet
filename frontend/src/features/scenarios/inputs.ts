/**
 * Входы сценария в сравнении (DESIGN §3.3, ARCHITECTURE §9): какие поля редактируются, как правка
 * ложится в `CalcInputs`, как найти различие поля в ответе `/scenarios/diff`.
 *
 * Здесь нет расчётов: только перенос значений по путям. Различия входов вычисляет backend;
 * для различия на уровне объекта (`vehicle_overrides.drone`: `null` против объекта) здесь лишь
 * выбирается значение нужного вложенного поля из того же ответа.
 */
import type { Schema } from '@/api/client'

export type CalcInputs = Schema<'CalcInputs'>
export type OrderDraft = Schema<'OrderDraft'>
export type Weather = Schema<'Weather'>
export type WeatherPreset = Schema<'WeatherPreset'>
export type Tariffs = Schema<'Tariffs'>
export type Provenance = Schema<'Provenance'>
export type InputDifference = Schema<'InputDifference'>
export type Tri = 'yes' | 'no' | 'unknown'
export type Precipitation = Weather['precipitation']
export type PresetId = Weather['preset']

/** Числовые поля, которые редактируются в сравнении. */
export const NUMBER_PATHS = [
  'weather.temperature_c',
  'weather.wind_ms',
  'weather.visibility_m',
  'weather.factors.drone_speed',
  'weather.factors.drone_range',
  'weather.factors.car_speed',
  'weather.factors.helicopter_speed',
  'forward.weight_kg',
  'return_cargo.weight_kg',
  'return_cargo.ready_after_min',
  'vehicle_overrides.drone.speed_kmh',
  'vehicle_overrides.drone.tariffs.fixed_rub',
  'vehicle_overrides.drone.tariffs.per_km_rub',
  'vehicle_overrides.drone.tariffs.per_hour_rub',
] as const

export type NumberPath = (typeof NUMBER_PATHS)[number]
export type InputPath = NumberPath | 'weather.preset' | 'weather.precipitation' | 'infrastructure.charging_site'

export const SPEED_PATH = 'vehicle_overrides.drone.speed_kmh' satisfies NumberPath
export type TariffKey = keyof Tariffs
export const TARIFF_KEYS: readonly TariffKey[] = ['fixed_rub', 'per_km_rub', 'per_hour_rub']
export const tariffPath = (k: TariffKey) => `vehicle_overrides.drone.tariffs.${k}` as NumberPath

/** Пустое поле допустимо: скорость — «из справочника», тариф — «тарифа нет». Остальные обязательны. */
export function isNullable(path: NumberPath): boolean {
  return path.startsWith('vehicle_overrides.')
}

// ── Полнота входов ─────────────────────────────────────────────────────

/**
 * Входы сценария полны, чтобы отправить их как `CalcInputs`. Сохранённый рассчитанный сценарий полон всегда;
 * неполный бывает только черновик базового, который ещё не рассчитан.
 * Проверяется лишь наличие разделов: значения проверяет backend (422 с путями полей).
 */
export function toCalcInputs(draft: OrderDraft | null | undefined): CalcInputs | null {
  if (!draft) return null
  const required = [
    draft.origin_id,
    draft.destination_id,
    draft.forward,
    draft.forward?.weight_kg,
    draft.deadline_h,
    draft.drone_id,
    draft.weather,
    draft.infrastructure,
    draft.vehicle_overrides,
    draft.downtime_applies,
  ]
  if (required.some((v) => v === null || v === undefined)) return null
  if (draft.return_cargo !== null && draft.return_cargo !== undefined && draft.return_cargo.weight_kg == null) return null
  return structuredClone(draft) as CalcInputs
}

// ── Чтение и запись по пути ────────────────────────────────────────────

/** Значение по пути «a.b.c»; путь прерван `null` или отсутствующим полем → `undefined`. */
export function getAt(source: unknown, path: string): unknown {
  let cur: unknown = source
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

function setDeep<T>(source: T, keys: readonly string[], value: unknown): T {
  const [head, ...rest] = keys
  if (head === undefined) return value as T
  const obj = (source ?? {}) as Record<string, unknown>
  return { ...obj, [head]: setDeep(obj[head], rest, value) } as T
}

export interface EditContext {
  /** Тарифы дрона из справочника: нужны, когда переопределения ещё нет (замена — всех трёх сразу). */
  referenceTariffs: Tariffs | null
}

/**
 * Применить правку поля к входам сценария.
 *
 * - Любое значение погоды → сценарий погоды становится «Своя» (`custom`).
 * - Скорость дрона: `null` — из справочника. Переопределение без скорости и без тарифов — `null` целиком.
 * - Тариф: переопределение тарифов заменяет все три сразу, поэтому недостающие берутся из справочника.
 */
export function applyEdit(inputs: CalcInputs, path: InputPath, value: unknown, ctx: EditContext): CalcInputs {
  if (path === 'weather.preset') return { ...inputs, weather: { ...inputs.weather, preset: value as PresetId } }
  if (path.startsWith('weather.')) {
    const next = setDeep(inputs, path.split('.'), value)
    return { ...next, weather: { ...next.weather, preset: 'custom' } }
  }
  if (path === SPEED_PATH) {
    const od = inputs.vehicle_overrides.drone
    return withDroneOverride(inputs, { speed_kmh: value as number | null, tariffs: od?.tariffs ?? null })
  }
  if (path.startsWith('vehicle_overrides.drone.tariffs.')) {
    const key = path.split('.').pop() as TariffKey
    const od = inputs.vehicle_overrides.drone
    const base = od?.tariffs ?? ctx.referenceTariffs
    if (!base) return inputs
    return withDroneOverride(inputs, { speed_kmh: od?.speed_kmh ?? null, tariffs: { ...base, [key]: value as number | null } })
  }
  if (path.startsWith('return_cargo.') && inputs.return_cargo === null) return inputs
  return setDeep(inputs, path.split('.'), value)
}

function withDroneOverride(inputs: CalcInputs, od: { speed_kmh: number | null; tariffs: Tariffs | null }): CalcInputs {
  const drone = od.speed_kmh === null && od.tariffs === null ? null : od
  return { ...inputs, vehicle_overrides: { ...inputs.vehicle_overrides, drone } }
}

/** Сбросить переопределение скорости или тарифов дрона к справочнику. */
export function resetOverride(inputs: CalcInputs, what: 'speed' | 'tariffs'): CalcInputs {
  const od = inputs.vehicle_overrides.drone
  if (!od) return inputs
  return withDroneOverride(inputs, what === 'speed' ? { ...od, speed_kmh: null } : { ...od, tariffs: null })
}

/** Выбрать погодный сценарий: значения и коэффициенты — из справочника; «Своя» оставляет текущие. */
export function applyPreset(inputs: CalcInputs, preset: PresetId, presets: readonly WeatherPreset[]): CalcInputs {
  if (preset === 'custom') return applyEdit(inputs, 'weather.preset', 'custom', { referenceTariffs: null })
  const ref = presets.find((p) => p.id === preset)
  if (!ref) return inputs
  return { ...inputs, weather: structuredClone(ref.weather) }
}

// ── Различия (ответ /scenarios/diff) ───────────────────────────────────

/** Значение поля в сценарии: известно, либо путь прерван `null` на уровне `at` (объекта нет). */
export type SideValue = { kind: 'value'; value: unknown } | { kind: 'absent'; at: string }

function dig(value: unknown, basePath: string, rest: readonly string[]): SideValue {
  let cur = value
  let at = basePath
  for (const key of rest) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return { kind: 'absent', at }
    cur = (cur as Record<string, unknown>)[key]
    at = `${at}.${key}`
  }
  if (cur === undefined) return { kind: 'absent', at }
  return { kind: 'value', value: cur }
}

function sameSide(x: SideValue, y: SideValue): boolean {
  if (x.kind !== y.kind) return false
  if (x.kind === 'absent' && y.kind === 'absent') return x.at === y.at
  return JSON.stringify((x as { value: unknown }).value) === JSON.stringify((y as { value: unknown }).value)
}

export interface FieldDifference {
  a: SideValue
  b: SideValue
}

/**
 * Различие поля по ответу `/scenarios/diff` (a — базовый, b — осторожный).
 * Различие по пути самого поля — как есть; по пути объекта-предка (`return_cargo`, `vehicle_overrides.drone`) —
 * значения этого поля внутри объекта, и только если они различаются.
 */
export function differenceFor(differences: readonly InputDifference[] | undefined, path: string): FieldDifference | null {
  if (!differences) return null
  for (const d of differences) {
    if (d.path === path) return { a: { kind: 'value', value: d.a ?? null }, b: { kind: 'value', value: d.b ?? null } }
    if (path.startsWith(`${d.path}.`)) {
      const rest = path.slice(d.path.length + 1).split('.')
      const a = dig(d.a, d.path, rest)
      const b = dig(d.b, d.path, rest)
      return sameSide(a, b) ? null : { a, b }
    }
  }
  return null
}

// ── Происхождение ──────────────────────────────────────────────────────

/** Путь поля входа → ключ `resolved.provenance_map` результата. */
export function provenanceKey(path: InputPath): string {
  if (path === 'return_cargo.ready_after_min') return 'return_cargo.ready_s'
  if (path.startsWith('vehicle_overrides.drone.')) return `vehicles.drone.${path.slice('vehicle_overrides.drone.'.length)}`
  return path
}

/** Происхождение строки: «ввод», если хоть одно из её значений введено пользователем; иначе первое известное. */
export function rowProvenance(map: Record<string, Provenance> | null | undefined, paths: readonly InputPath[]): Provenance | null {
  if (!map) return null
  const found = paths.map((p) => map[provenanceKey(p)]).filter((p): p is Provenance => Boolean(p))
  return found.find((p) => p.kind === 'user_input') ?? found[0] ?? null
}
