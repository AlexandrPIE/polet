/**
 * Подписи и выборки по результату расчёта для интерфейса. Здесь нет формул: только слова для значений
 * контракта и отбор причин из `findings`.
 */
import type { Schema } from '@/api/client'
import type { Mode } from '@/shared/ui'

export type CalculationResult = Schema<'CalculationResult'>
export type VehicleResult = Schema<'VehicleResult'>
export type Finding = Schema<'Finding'>
export type Phase = Schema<'Phase'>
export type PhaseKind = Phase['kind']
export type Cycle = Schema<'Cycle'>
export type Weather = Schema<'Weather'>
export type WeatherPreset = Schema<'WeatherPreset'>
export type Infrastructure = Schema<'Infrastructure'>
export type Provenance = Schema<'Provenance'>
export type Vehicle = Schema<'Vehicle'>
export type VehicleOverrides = Schema<'VehicleOverrides'>
export type VehicleOverride = Schema<'VehicleOverride'>
export type Tariffs = Schema<'Tariffs'>
export type Source = Schema<'Source'>
export type AirRoute = Schema<'AirRoute'>
export type RoadRoute = Schema<'RoadRoute'>
export type Connectivity = Infrastructure['connectivity']
export type Precipitation = Weather['precipitation']
export type ProvenanceMap = Record<string, Provenance>

export const MODES: readonly Mode[] = ['drone', 'car', 'helicopter']

/** Название вида транспорта строчными — в середине фразы. */
export const MODE_NAME_LOWER: Record<Mode, string> = { drone: 'дрон', car: 'автомобиль', helicopter: 'вертолёт' }

export const PHASE_LABEL: Record<PhaseKind, string> = {
  prep: 'Подготовка',
  wait_forward: 'Ожидание готовности груза',
  outbound: 'Путь туда',
  unload: 'Передача груза на площадке',
  site_charge: 'Зарядка на площадке',
  wait_return: 'Ожидание обратного груза',
  load: 'Погрузка обратного груза',
  inbound: 'Путь обратно',
  handover: 'Передача обратного груза на базе',
  service: 'Обслуживание после цикла',
}

export const PRECIPITATION_LABEL: Record<Precipitation, string> = { none: 'без осадков', light: 'слабые осадки', heavy: 'сильные осадки' }
export const PRECIPITATION_SHORT: Record<Precipitation, string> = { none: 'Нет', light: 'Слабые', heavy: 'Сильные' }

export const CONNECTIVITY_LABEL: Record<Connectivity, string> = { full: 'Полная', partial: 'Частичная', unknown: 'Неизвестно' }

export const SEVERITY_LABEL: Record<Finding['severity'], string> = {
  fail: 'Не проходит',
  insufficient: 'Недостаточно данных',
  risk: 'Риски',
  info: 'К сведению',
}

export const WEATHER_PRESET_LABEL: Record<Weather['preset'], string> = {
  favorable: 'Благоприятная',
  cautious: 'Осторожная',
  adverse: 'Неблагоприятная',
  custom: 'Своя',
}

const ROAD_CODES: readonly Finding['code'][] = ['road_route_not_found', 'road_snap_too_far', 'road_route_unavailable']

/** Причины, из-за которых транспорт не проходит или данных недостаточно (по важности). */
export function blockingFindings(vr: VehicleResult): Finding[] {
  return [...vr.findings.filter((f) => f.severity === 'fail'), ...vr.findings.filter((f) => f.severity === 'insufficient')]
}

/** Главная причина статуса — одна фраза для карточки. */
export function primaryReason(vr: VehicleResult): Finding | null {
  return blockingFindings(vr)[0] ?? null
}

/** Причина отсутствия дорожного маршрута из результата автомобиля. */
export function roadFinding(vr: VehicleResult | null | undefined): Finding | null {
  return vr?.findings.find((f) => ROAD_CODES.includes(f.code)) ?? null
}

/** Сколько причин и рисков у транспорта (для счётчика вкладки «Риски»). */
export function countIssues(vr: VehicleResult | null | undefined): number {
  return vr ? vr.findings.filter((f) => f.severity !== 'info').length : 0
}

/** Допущение о простое из списка допущений результата (§7.6). */
export function downtimeAssumption(result: CalculationResult | null | undefined): string | null {
  return result?.assumptions.find((a) => a.startsWith('Производство простаивает')) ?? null
}
