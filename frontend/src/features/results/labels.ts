/**
 * Подписи и выборки по результату расчёта для интерфейса. Здесь нет формул: только слова для значений
 * контракта и отбор причин из `findings`.
 */
import type { Schema } from '@/api/client'
import { formatDuration, isPresent } from '@/shared/lib/format'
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

// ── Длительности словами: опоздание, ожидание, разница ──────────────────

/**
 * Допуск времени (как `TIME_EPS_S` в `backend/app/domain/schedule.py`, 1 мс). Нужен только для разностей,
 * которые сервер отдаёт неокруглёнными (`*_diff_s`): 1e-6 с — это ноль, а не «позже». Опоздание и ожидание
 * сервер уже нормирует сам (в срок — ровно 0), их признак — `> 0`.
 */
export const TIME_EPS_S = 1e-3

/** Длительность для «опоздание …» и «ожидание …»: «3 мин», «меньше минуты». Округление — как у `formatDuration`. */
export function durationWords(seconds: number): string {
  return Math.round(Math.abs(seconds) / 60) === 0 ? 'меньше минуты' : formatDuration(Math.abs(seconds))
}

/** Опоздание есть: признак сервера `late_s > 0` (в срок он отдаёт ровно 0). */
export function isLate(lateS: number | null | undefined): lateS is number {
  return isPresent(lateS) && lateS > 0
}

/** «опоздание 3 мин» / «опоздание меньше минуты». Вызывать, когда опоздание есть (`isLate`). */
export function latenessText(lateS: number): string {
  return `опоздание ${durationWords(lateS)}`
}

/** Ожидание есть: сервер заводит фазу ожидания только при ненулевом ожидании (иначе 0). */
export function hasWait(waitS: number | null | undefined): waitS is number {
  return isPresent(waitS) && waitS > 0
}

/** Разность времени отличима от нуля (за пределом допуска `TIME_EPS_S`). */
export function isNonZeroDiff(seconds: number | null | undefined): seconds is number {
  return isPresent(seconds) && Math.abs(seconds) > TIME_EPS_S
}
