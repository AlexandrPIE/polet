/**
 * Подписи значений входов для подсказки различия «в базовом: −12 °C» (DESIGN §3.3).
 * Только перевод в строку через shared/lib/format.ts.
 */
import {
  formatMass,
  formatMinutes,
  formatNumber,
  formatSpeed,
  formatTariff,
  formatTemperature,
  formatVisibility,
  formatWind,
  NO_DATA,
} from '@/shared/lib/format'
import type { InputPath, Precipitation, PresetId, SideValue, Tri } from './inputs'

export const PRESET_LABEL: Record<PresetId, string> = {
  favorable: 'Благоприятная',
  cautious: 'Осторожная',
  adverse: 'Неблагоприятная',
  custom: 'Своя',
}

export const PRECIPITATION_LABEL: Record<Precipitation, string> = { none: 'нет', light: 'слабые', heavy: 'сильные' }

export const TRI_LABEL: Record<Tri, string> = { yes: 'да', no: 'нет', unknown: 'неизвестно' }

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

/** Значение поля другого сценария словами. */
export function describeValue(path: InputPath, side: SideValue): string {
  if (side.kind === 'absent') {
    if (side.at === 'return_cargo') return 'без обратного груза'
    if (side.at.startsWith('vehicle_overrides.')) return 'по справочнику'
    return NO_DATA
  }
  const v = side.value
  if (path === 'weather.preset') return PRESET_LABEL[v as PresetId] ?? String(v)
  if (path === 'weather.precipitation') return `осадки: ${PRECIPITATION_LABEL[v as Precipitation] ?? String(v)}`
  if (path === 'infrastructure.charging_site') return TRI_LABEL[v as Tri] ?? String(v)
  if (path === 'vehicle_overrides.drone.speed_kmh') return v === null ? 'по справочнику' : formatSpeed(num(v))
  if (path.startsWith('vehicle_overrides.drone.tariffs.')) {
    if (v === null) return 'тарифа нет'
    const per = path.endsWith('fixed_rub') ? 'вылет' : path.endsWith('per_km_rub') ? 'км' : 'ч'
    return formatTariff(num(v), per)
  }
  switch (path) {
    case 'weather.temperature_c':
      return formatTemperature(num(v))
    case 'weather.wind_ms':
      return formatWind(num(v))
    case 'weather.visibility_m':
      return formatVisibility(num(v))
    case 'weather.factors.drone_speed':
    case 'weather.factors.drone_range':
    case 'weather.factors.car_speed':
    case 'weather.factors.helicopter_speed':
      return num(v) === null ? NO_DATA : `×${formatNumber(num(v), { maxFraction: 2 })}`
    case 'forward.weight_kg':
    case 'return_cargo.weight_kg':
      return formatMass(num(v))
    case 'return_cargo.ready_after_min':
      return formatMinutes(num(v))
    default:
      return NO_DATA
  }
}
