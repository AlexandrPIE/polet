/**
 * Тексты строки очереди и карточки заявки (DESIGN §3.6). Только сборка строк из ответа API
 * и форматтеров `shared/lib/format.ts`; никаких расчётов времени и стоимости.
 */
import type { Point, QueueFilters, RequestPriority, RequestRow, RequestState } from '@/api/queries'
import { PRIORITY_TEXT, REQUEST_STATE_TEXT } from '@/shared/ui/RequestChips'
import {
  formatAt,
  formatAtDate,
  formatDeadlineDelta,
  formatMass,
  formatRubPerMin,
  isPresent,
  NBSP,
  plural,
} from '@/shared/lib/format'
import { isLaterAt, sameDateAt } from './time'

export type CargoKind = RequestRow['cargo']['kind']

export const CARGO_KIND_TEXT: Record<CargoKind, string> = {
  part: 'Деталь',
  consumable: 'Расходные материалы',
  sample: 'Пробы',
  other: 'Другое',
}

export const PRIORITY_HINT: Record<RequestPriority, string> = {
  emergency: 'Поломка остановила или ограничила работу оборудования',
  urgent: 'Есть жёсткий срок получения',
  routine: 'Поставка входит в обычное снабжение',
}

export const PRIORITY_ORDER: readonly RequestPriority[] = ['emergency', 'urgent', 'routine']
export const STATE_ORDER: readonly RequestState[] = ['open', 'assigned', 'in_transit', 'delivered', 'cancelled']

/** «1 место», «3 места», «5 мест». */
export function formatPlaces(units: number): string {
  return `${units}${NBSP}${plural(units, ['место', 'места', 'мест'])}`
}

export type PointLike = Pick<Point, 'id' | 'name' | 'role'>

/** Короткое имя точки для строки: база — «База», площадка «Северная» — «Северная». */
export function pointShortName(points: readonly PointLike[] | undefined, id: string): string {
  const p = points?.find((x) => x.id === id)
  if (!p) return id
  if (p.role === 'base') return 'База'
  const quoted = /«([^»]+)»/.exec(p.name)
  return quoted?.[1] ?? p.name
}

/** Полное имя точки из справочника. */
export function pointName(points: readonly PointLike[] | undefined, id: string): string {
  return points?.find((x) => x.id === id)?.name ?? id
}

/** id базы (роль точки `base`); нет справочника — `null`. */
export function baseIdOf(points: readonly PointLike[] | undefined): string | null {
  return points?.find((p) => p.role === 'base')?.id ?? null
}

/** «Датчик давления · 4 кг · 1 место». */
export function cargoLine(r: Pick<RequestRow, 'cargo'>): string {
  return [r.cargo.name, formatMass(r.cargo.weight_kg), formatPlaces(r.cargo.units)].join(' · ')
}

/** «База → Северная». */
export function routeLine(r: Pick<RequestRow, 'origin_id' | 'destination_id'>, points: readonly PointLike[] | undefined): string {
  return `${pointShortName(points, r.origin_id)} → ${pointShortName(points, r.destination_id)}`
}

/** Момент: время, а если дата отличается от даты часов сценария — дата и время. */
export function formatAtNear(at: string, clockAt: string | null | undefined): string {
  return clockAt && !sameDateAt(at, clockAt) ? formatAtDate(at) : formatAt(at)
}

export interface DeadlineInfo {
  /** «до 09:45» */
  until: string
  /** «осталось 45 мин» / «Просрочена на 12 мин»; `null` — отметки нет (заявка в пути или закрыта). */
  delta: string | null
  overdue: boolean
}

/** Срок строки: «до 09:45 · осталось 45 мин»; просрочка — по `deadline_delta_s` из ответа API. */
export function deadlineInfo(r: Pick<RequestRow, 'deadline_at' | 'deadline_delta_s'>, clockAt?: string | null): DeadlineInfo {
  const delta = r.deadline_delta_s
  return {
    until: `до ${formatAtNear(r.deadline_at, clockAt)}`,
    delta: isPresent(delta) ? formatDeadlineDelta(delta) : null,
    overdue: isPresent(delta) && delta < 0,
  }
}

/** Последствия простоя: «Остановлен насос · 10 000 ₽/мин»; ставка неизвестна — «ставка: нет данных». */
export function downtimeLine(r: Pick<RequestRow, 'causes_downtime' | 'reason' | 'downtime_rate_rub_per_min'>): string | null {
  if (!r.causes_downtime) return null
  const rate = isPresent(r.downtime_rate_rub_per_min) ? formatRubPerMin(r.downtime_rate_rub_per_min) : 'ставка: нет данных'
  return `${r.reason?.trim() || 'Простой производства'} · ${rate}`
}

/**
 * Последняя строка по смыслу заявки (DESIGN §3.6): у простоя — причина и ставка; у проб и груза
 * с готовностью позже часов — «готовы в 09:40»; получатель-подразделение — «для: Лаборатория».
 */
export function contextLine(
  r: Pick<RequestRow, 'causes_downtime' | 'reason' | 'downtime_rate_rub_per_min' | 'cargo' | 'ready_at' | 'recipient_unit'>,
  clockAt: string | null | undefined,
): string | null {
  const parts: string[] = []
  const downtime = downtimeLine(r)
  if (downtime) parts.push(downtime)
  const readyLater = clockAt ? isLaterAt(r.ready_at, clockAt) === true : false
  if (r.cargo.kind === 'sample' || readyLater) {
    const word = r.cargo.kind === 'sample' || r.cargo.units > 1 ? 'готовы' : 'готов'
    parts.push(`${word} в ${formatAtNear(r.ready_at, clockAt)}`)
  }
  if (r.recipient_unit?.trim()) parts.push(`для: ${r.recipient_unit.trim()}`)
  return parts.length ? parts.join(' · ') : null
}

/**
 * Масса одного места: «2 кг» (масса места = общая масса / число мест, §15.3). Неполный ввод — `null`.
 * Это пояснение к вводу, а не расчёт рейса: подсказка под полем должна обновляться до отправки.
 */
export function perUnitMass(weightKg: number | null | undefined, units: number | null | undefined): string | null {
  if (!isPresent(weightKg) || !isPresent(units) || weightKg <= 0 || units < 1 || !Number.isInteger(units)) return null
  return formatMass(weightKg / units)
}

/** Подсказка под полем массы: «2 кг на место». */
export function perUnitLine(weightKg: number | null | undefined, units: number | null | undefined): string | null {
  const m = perUnitMass(weightKg, units)
  return m ? `${m} на место` : null
}

/** Номер заявки из адреса `/requests/:id`: целое > 0, иначе `null`. */
export function parseRequestId(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

// ── Сводка очереди ───────────────────────────────────────────────────────

export interface QueueSummary {
  total: number
  byPriority: Record<RequestPriority, number>
  /** Открытая заявка с наименьшим `deadline_delta_s` из ответа API. */
  nearest: RequestRow | null
}

/** Сводка по строкам открытой очереди: сколько по приоритетам и у какой ближайший срок. */
export function summarizeQueue(items: readonly RequestRow[]): QueueSummary {
  const byPriority: Record<RequestPriority, number> = { emergency: 0, urgent: 0, routine: 0 }
  let nearest: RequestRow | null = null
  let total = 0
  for (const r of items) {
    if (r.state !== 'open') continue
    total += 1
    byPriority[r.priority] += 1
    if (isPresent(r.deadline_delta_s) && (nearest === null || r.deadline_delta_s < (nearest.deadline_delta_s as number))) nearest = r
  }
  return { total, byPriority, nearest }
}

/**
 * Встречные открытые заявки с базы на площадку-отправитель (DESIGN §3.6, ARCHITECTURE §15.4, D21):
 * для заявки с площадки план строится от заявки с базы, а эта едет обратным грузом.
 */
export function forwardRequestsFor(
  request: Pick<RequestRow, 'id' | 'origin_id'>,
  items: readonly RequestRow[],
  baseId: string | null,
): RequestRow[] {
  if (!baseId) return []
  return items.filter((r) => r.id !== request.id && r.state === 'open' && r.origin_id === baseId && r.destination_id === request.origin_id)
}

// ── Фильтр состояния ─────────────────────────────────────────────────────

export type StateFilterValue = RequestState | 'all' | 'mixed'

/** Состояния из адреса → значение списка «Состояние». Пусто — «Открытые» (по умолчанию сервера). */
export function stateFilterValue(states: readonly RequestState[]): StateFilterValue {
  if (states.length === 0) return 'open'
  if (STATE_ORDER.every((s) => states.includes(s))) return 'all'
  if (states.length === 1) return states[0]!
  return 'mixed'
}

/** Значение списка «Состояние» → состояния для адреса. «Открытые» — пусто (по умолчанию). */
export function statesForFilter(value: Exclude<StateFilterValue, 'mixed'>): RequestState[] {
  if (value === 'open') return []
  if (value === 'all') return [...STATE_ORDER]
  return [value]
}

export const STATE_FILTER_TEXT: Record<Exclude<StateFilterValue, 'mixed'>, string> = {
  open: 'Открытые',
  assigned: 'Назначенные',
  in_transit: 'В пути',
  delivered: 'Доставленные',
  cancelled: 'Отменённые',
  all: 'Все',
}

// ── Активные фильтры ─────────────────────────────────────────────────────

export function hasActiveFilters(f: QueueFilters): boolean {
  return Boolean(f.pointId) || f.priorities.length > 0 || f.states.length > 0
}

/** Активные фильтры словами: «Северная · Аварийная, Срочная · Назначенные». */
export function activeFiltersText(f: QueueFilters, points: readonly PointLike[] | undefined): string {
  const parts: string[] = []
  if (f.pointId) parts.push(pointShortName(points, f.pointId))
  if (f.priorities.length) parts.push(f.priorities.map((p) => PRIORITY_TEXT[p]).join(', '))
  const state = stateFilterValue(f.states)
  if (f.states.length) parts.push(state === 'mixed' ? f.states.map((s) => REQUEST_STATE_TEXT[s]).join(', ') : STATE_FILTER_TEXT[state])
  return parts.join(' · ')
}

export const PLAN_STATUS_TEXT = {
  confirmed: 'Подтверждён',
  in_progress: 'Выполняется',
  completed: 'Выполнен',
  cancelled: 'Отменён',
} as const
