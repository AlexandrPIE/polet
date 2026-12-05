/**
 * Состояние в адресе (ARCHITECTURE §13.1).
 *
 * Фильтры очереди — параметры `?point=&priority=&state=` (повторяемые `priority` и `state`).
 * Один разбор на всё приложение: панель очереди (T2C) и карта (клик по маркеру, счётчики)
 * читают и пишут фильтры только через эти функции.
 */
import { matchPath } from 'react-router'
import type { QueueFilters, RequestPriority, RequestState } from '@/api/queries'

const STATES: readonly RequestState[] = ['open', 'assigned', 'in_transit', 'delivered', 'cancelled']
const PRIORITIES: readonly RequestPriority[] = ['emergency', 'urgent', 'routine']

export const QUEUE_PARAM = { point: 'point', priority: 'priority', state: 'state' } as const

function pick<T extends string>(values: string[], allowed: readonly T[]): T[] {
  const out: T[] = []
  for (const v of values) if ((allowed as readonly string[]).includes(v) && !out.includes(v as T)) out.push(v as T)
  return out
}

/** Фильтры очереди из строки адреса. Неизвестные значения отбрасываются. */
export function queueFiltersFromSearch(search: URLSearchParams | string): QueueFilters {
  const p = typeof search === 'string' ? new URLSearchParams(search) : search
  const point = p.get(QUEUE_PARAM.point)?.trim()
  return {
    pointId: point ? point : null,
    states: pick(p.getAll(QUEUE_PARAM.state), STATES),
    priorities: pick(p.getAll(QUEUE_PARAM.priority), PRIORITIES),
  }
}

/** Записывает фильтры в параметры адреса, не трогая остальные параметры. */
export function queueFiltersToSearch(filters: QueueFilters, base: URLSearchParams | string = ''): URLSearchParams {
  const p = new URLSearchParams(typeof base === 'string' ? base : base.toString())
  p.delete(QUEUE_PARAM.point)
  p.delete(QUEUE_PARAM.state)
  p.delete(QUEUE_PARAM.priority)
  if (filters.pointId) p.set(QUEUE_PARAM.point, filters.pointId)
  for (const s of filters.states) p.append(QUEUE_PARAM.state, s)
  for (const pr of filters.priorities) p.append(QUEUE_PARAM.priority, pr)
  return p
}

/** Клик по маркеру на вкладке «Заявки»: фильтр по точке; повторный клик по той же точке снимает фильтр. */
export function togglePointFilter(search: URLSearchParams | string, pointId: string): URLSearchParams {
  const filters = queueFiltersFromSearch(search)
  return queueFiltersToSearch({ ...filters, pointId: filters.pointId === pointId ? null : pointId }, search)
}

// ── Режим по адресу ──────────────────────────────────────────────────────

export type AppView =
  | { kind: 'queue'; requestId: number | null }
  | { kind: 'planPreview'; requestId: number }
  | { kind: 'calc'; orderId: string | null }
  | { kind: 'compare'; orderId: string }
  | { kind: 'orderMonitor'; orderId: string }
  | { kind: 'plan'; planId: number }
  | { kind: 'planMonitor'; planId: number }
  | { kind: 'journal' }
  | { kind: 'analytics' }
  | { kind: 'analyticsFlight'; flightId: string }
  | { kind: 'about' }
  | { kind: 'other' }

const num = (v: string | undefined): number | null => {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Что открыто по адресу (ARCHITECTURE §13.1). Карта и оболочка решают по нему, что показывать. */
export function viewFromPath(pathname: string): AppView {
  const m = (pattern: string) => matchPath({ path: pattern, end: true }, pathname)
  if (m('/')) return { kind: 'queue', requestId: null }
  let r = m('/requests/:id')
  if (r) return { kind: 'queue', requestId: num(r.params.id) }
  // Чат происшествия открывается поверх очереди (правая панель).
  if (m('/incidents/new') || m('/incidents/:id')) return { kind: 'queue', requestId: null }
  r = m('/requests/:id/plan')
  if (r) {
    const id = num(r.params.id)
    return id ? { kind: 'planPreview', requestId: id } : { kind: 'other' }
  }
  if (m('/calc')) return { kind: 'calc', orderId: null }
  r = m('/orders/:id')
  if (r) return { kind: 'calc', orderId: r.params.id ?? null }
  r = m('/orders/:id/compare')
  if (r?.params.id) return { kind: 'compare', orderId: r.params.id }
  r = m('/orders/:id/monitor')
  if (r?.params.id) return { kind: 'orderMonitor', orderId: r.params.id }
  r = m('/plans/:id')
  if (r) {
    const id = num(r.params.id)
    return id ? { kind: 'plan', planId: id } : { kind: 'other' }
  }
  r = m('/plans/:id/monitor')
  if (r) {
    const id = num(r.params.id)
    return id ? { kind: 'planMonitor', planId: id } : { kind: 'other' }
  }
  if (m('/journal')) return { kind: 'journal' }
  if (m('/analytics')) return { kind: 'analytics' }
  r = m('/analytics/flights/:id')
  if (r?.params.id) return { kind: 'analyticsFlight', flightId: r.params.id }
  if (m('/about')) return { kind: 'about' }
  return { kind: 'other' }
}
