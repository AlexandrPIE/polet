/**
 * Подписи и отбор строк раздела «Аналитика полётов». Формул здесь нет: итоги, доли и эффект считает backend
 * (ARCHITECTURE §16); фронтенд только подписывает значения и фильтрует уже готовые строки таблицы.
 */
import { DEFAULT_DAYS, type CargoOutcome, type FlightCargo, type FlightEvent, type FlightOutcome, type FlightRow, type PeriodQuery } from './api'

/** Статус рейса словом и знаком: различим без цвета (DESIGN §5.5). */
export const OUTCOME_TEXT: Record<FlightOutcome, string> = {
  success: 'Успешный',
  late: 'С опозданием',
  failed: 'Неуспешный',
  in_flight: 'В пути',
}

export const OUTCOME_GLYPH: Record<FlightOutcome, string> = {
  success: '✓',
  late: '◷',
  failed: '✕',
  in_flight: '➝',
}

export const OUTCOME_ORDER: readonly FlightOutcome[] = ['success', 'late', 'failed', 'in_flight']

export const CARGO_OUTCOME_TEXT: Record<CargoOutcome, string> = {
  delivered_on_time: 'Передан в срок',
  delivered_late: 'Передан с опозданием',
  partial: 'Передан частично',
  not_delivered: 'Не передан',
  in_transit: 'Ещё в пути',
}

export const PRIORITY_TEXT: Record<FlightCargo['priority'], string> = {
  emergency: 'Аварийная',
  urgent: 'Срочная',
  routine: 'Плановая',
}

/** События, которые в истории стоит выделить: связь и отклонения от плана. */
export function isNotableEvent(e: FlightEvent): boolean {
  return [
    'link_lost',
    'link_restored',
    'departure_delayed',
    'flight_aborted',
    'returned_to_base',
    'return_not_loaded',
    'forward_delivered',
    'return_handed_over',
    'flight_completed',
  ].includes(e.type)
}

// ── Фильтр и поиск таблицы ───────────────────────────────────────────────

export type OutcomeFilter = FlightOutcome | 'all'

export const FILTER_PARAM = { status: 'status', query: 'q' } as const

export function outcomeFilterFrom(value: string | null): OutcomeFilter {
  return value && (OUTCOME_ORDER as readonly string[]).includes(value) ? (value as FlightOutcome) : 'all'
}

function normalize(text: string): string {
  return text.toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()
}

/**
 * Строки по статусу и поиску. Поиск — по номеру рейса, названию пункта отправления или назначения и номеру
 * заявки; без учёта регистра, «ё» = «е». Порядок строк не меняется (backend отдаёт новые сверху).
 */
export function filterFlights(rows: readonly FlightRow[], status: OutcomeFilter, query: string): FlightRow[] {
  const q = normalize(query)
  return rows.filter((r) => {
    if (status !== 'all' && r.outcome !== status) return false
    if (!q) return true
    const haystack = [
      r.code,
      r.origin_name,
      r.destination_name,
      ...r.forward.map((c) => c.request_ref),
      ...r.return_cargo.map((c) => c.request_ref),
    ]
    return haystack.some((h) => normalize(h).includes(q))
  })
}

/** Число строк по статусу — для подписей фильтра. */
export function countByOutcome(rows: readonly FlightRow[]): Record<FlightOutcome, number> {
  const out: Record<FlightOutcome, number> = { success: 0, late: 0, failed: 0, in_flight: 0 }
  for (const r of rows) out[r.outcome] += 1
  return out
}

// ── Период в адресе ──────────────────────────────────────────────────────

export const PERIOD_PARAM = { days: 'days', from: 'from', to: 'to' } as const

/** Готовые периоды: последние N суток до часов сценария. */
export const PERIOD_PRESETS: readonly number[] = [7, 30]

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Период из адреса: `?from=&to=` (обе даты YYYY-MM-DD) или `?days=` (1–60); иначе — последние 30 суток.
 * Даты проверяет и обрезает по часам сценария backend; здесь — только разбор строки.
 */
export function periodFromSearch(search: URLSearchParams): PeriodQuery {
  const from = search.get(PERIOD_PARAM.from)
  const to = search.get(PERIOD_PARAM.to)
  if (from && to && ISO_DATE.test(from) && ISO_DATE.test(to)) return { from, to }
  const days = Number(search.get(PERIOD_PARAM.days))
  if (Number.isInteger(days) && days >= 1 && days <= 60) return { days }
  return { days: DEFAULT_DAYS }
}

/** Записывает период в адрес, не трогая фильтр и поиск. 30 суток — без параметров. */
export function periodToSearch(period: PeriodQuery, base: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base)
  p.delete(PERIOD_PARAM.days)
  p.delete(PERIOD_PARAM.from)
  p.delete(PERIOD_PARAM.to)
  if ('from' in period) {
    p.set(PERIOD_PARAM.from, period.from)
    p.set(PERIOD_PARAM.to, period.to)
  } else if (period.days !== DEFAULT_DAYS) {
    p.set(PERIOD_PARAM.days, String(period.days))
  }
  return p
}

/** Почему пару дат нельзя применить; `null` — можно. Сравнение строк YYYY-MM-DD — лексикографическое. */
export function datesProblem(from: string, to: string, maxDate: string | null): string | null {
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) return 'Укажите обе даты'
  if (from > to) return 'Дата начала позже даты конца'
  if (maxDate && from > maxDate) return 'Дата начала позже часов сценария'
  return null
}
