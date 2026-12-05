import { describe, expect, it } from 'vitest'
import type { RequestRow } from '@/api/queries'
import { NBSP } from '@/shared/lib/format'
import {
  activeFiltersText,
  cargoLine,
  contextLine,
  deadlineInfo,
  formatPlaces,
  forwardRequestsFor,
  hasActiveFilters,
  parseRequestId,
  perUnitLine,
  pointShortName,
  routeLine,
  stateFilterValue,
  statesForFilter,
  summarizeQueue,
} from './display'

const CLOCK = '2026-12-07T09:00:00+09:00'
const points = [
  { id: 'base', name: 'База снабжения и лаборатория (условная)', role: 'base' as const },
  { id: 'pad-north', name: 'Площадка «Северная»', role: 'site' as const },
  { id: 'pad-south', name: 'Площадка «Южная»', role: 'site' as const },
]

function row(patch: Partial<RequestRow> & { id: number }): RequestRow {
  return {
    version: 1,
    origin_id: 'base',
    destination_id: 'pad-north',
    recipient_unit: null,
    cargo: { name: 'Датчик давления', kind: 'part', units: 1, weight_kg: 4, divisible: false },
    created_at: '2026-12-07T08:40:00+09:00',
    ready_at: CLOCK,
    deadline_at: '2026-12-07T09:45:00+09:00',
    priority: 'emergency',
    reason: 'Остановлен насос',
    causes_downtime: true,
    downtime_rate_rub_per_min: 10000,
    state: 'open',
    plan_id: null,
    plan_direction: null,
    linked_forward_request_id: null,
    source_order_id: null,
    provenance: { kind: 'synthetic', source_id: null, note: null, as_of: null },
    updated_at: CLOCK,
    deadline_delta_s: 2700,
    ...patch,
  }
}

const n = (s: string) => s.replaceAll(NBSP, ' ')

describe('строка очереди (DESIGN §3.6)', () => {
  it('№ 101: груз, направление, срок, простой', () => {
    const r = row({ id: 101 })
    expect(n(cargoLine(r))).toBe('Датчик давления · 4 кг · 1 место')
    expect(routeLine(r, points)).toBe('База → Северная')
    const d = deadlineInfo(r, CLOCK)
    expect(d.until).toBe('до 09:45')
    expect(n(d.delta!)).toBe('осталось 45 мин')
    expect(d.overdue).toBe(false)
    expect(n(contextLine(r, CLOCK)!)).toBe('Остановлен насос · 10 000 ₽/мин')
  })
  it('№ 102: пробы с готовностью позже часов и получателем', () => {
    const r = row({
      id: 102,
      origin_id: 'pad-north',
      destination_id: 'base',
      recipient_unit: 'Лаборатория',
      cargo: { name: 'Пробы нефти', kind: 'sample', units: 1, weight_kg: 2, divisible: false },
      ready_at: '2026-12-07T09:40:00+09:00',
      priority: 'urgent',
      reason: 'Приёмка лаборатории до 10:15',
      causes_downtime: false,
      downtime_rate_rub_per_min: null,
    })
    expect(routeLine(r, points)).toBe('Северная → База')
    expect(contextLine(r, CLOCK)).toBe('готовы в 09:40 · для: Лаборатория')
  })
  it('простой с неизвестной ставкой — «ставка: нет данных», а не ноль', () => {
    expect(contextLine(row({ id: 1, downtime_rate_rub_per_min: null }), CLOCK)).toBe('Остановлен насос · ставка: нет данных')
  })
  it('груз без особенностей — последней строки нет', () => {
    expect(contextLine(row({ id: 103, causes_downtime: false, downtime_rate_rub_per_min: null, reason: null }), CLOCK)).toBeNull()
  })
  it('просрочка — по deadline_delta_s из ответа API, словом', () => {
    const d = deadlineInfo(row({ id: 1, deadline_delta_s: -720 }), CLOCK)
    expect(n(d.delta!)).toBe('Просрочена на 12 мин')
    expect(d.overdue).toBe(true)
  })
  it('нет отметки срока (в пути, закрыта) — только «до …»', () => {
    const d = deadlineInfo(row({ id: 1, state: 'delivered', deadline_delta_s: null }), CLOCK)
    expect(d.delta).toBeNull()
    expect(d.overdue).toBe(false)
  })
  it('срок на другую дату — с датой', () => {
    expect(deadlineInfo(row({ id: 1, deadline_at: '2026-12-08T10:00:00+09:00' }), CLOCK).until).toBe('до 08.12.2026, 10:00')
  })
  it('склонение мест и масса места', () => {
    expect(n(formatPlaces(1))).toBe('1 место')
    expect(n(formatPlaces(3))).toBe('3 места')
    expect(n(formatPlaces(5))).toBe('5 мест')
    expect(n(perUnitLine(4, 2)!)).toBe('2 кг на место')
    expect(perUnitLine(4, 1.5)).toBeNull()
    expect(perUnitLine(null, 2)).toBeNull()
  })
  it('короткие имена точек', () => {
    expect(pointShortName(points, 'base')).toBe('База')
    expect(pointShortName(points, 'pad-south')).toBe('Южная')
    expect(pointShortName(points, 'pad-x')).toBe('pad-x')
  })
})

describe('сводка и встречные заявки', () => {
  it('сводка считает открытые по приоритетам и берёт ближайший срок из ответа API', () => {
    const s = summarizeQueue([
      row({ id: 101, deadline_delta_s: 2700 }),
      row({ id: 102, priority: 'urgent', deadline_delta_s: 4500 }),
      row({ id: 104, priority: 'routine', deadline_delta_s: -60 }),
      row({ id: 9, state: 'assigned', deadline_delta_s: -9999 }),
    ])
    expect(s.total).toBe(3)
    expect(s.byPriority).toEqual({ emergency: 1, urgent: 1, routine: 1 })
    expect(s.nearest?.id).toBe(104)
  })
  it('для заявки с площадки — открытые заявки с базы на эту площадку', () => {
    const from = row({ id: 104, origin_id: 'pad-south', destination_id: 'base' })
    const items = [
      row({ id: 103, origin_id: 'base', destination_id: 'pad-south' }),
      row({ id: 101, origin_id: 'base', destination_id: 'pad-north' }),
      row({ id: 7, origin_id: 'base', destination_id: 'pad-south', state: 'assigned' }),
      from,
    ]
    expect(forwardRequestsFor(from, items, 'base').map((r) => r.id)).toEqual([103])
    expect(forwardRequestsFor(from, items, null)).toEqual([])
  })
})

describe('фильтры', () => {
  it('состояние: пусто — «Открытые», все пять — «Все»', () => {
    expect(stateFilterValue([])).toBe('open')
    expect(stateFilterValue(['assigned'])).toBe('assigned')
    expect(stateFilterValue(['open', 'assigned', 'in_transit', 'delivered', 'cancelled'])).toBe('all')
    expect(stateFilterValue(['open', 'assigned'])).toBe('mixed')
    expect(statesForFilter('open')).toEqual([])
    expect(statesForFilter('all')).toHaveLength(5)
    expect(statesForFilter('cancelled')).toEqual(['cancelled'])
  })
  it('активные фильтры видны словами', () => {
    const f = { pointId: 'pad-north', priorities: ['emergency' as const, 'urgent' as const], states: ['assigned' as const] }
    expect(hasActiveFilters(f)).toBe(true)
    expect(hasActiveFilters({ pointId: null, priorities: [], states: [] })).toBe(false)
    expect(activeFiltersText(f, points)).toBe('Северная · Аварийная, Срочная · Назначенные')
  })
  it('номер заявки из адреса', () => {
    expect(parseRequestId('101')).toBe(101)
    expect(parseRequestId('0')).toBeNull()
    expect(parseRequestId('1e3')).toBeNull()
    expect(parseRequestId(undefined)).toBeNull()
  })
})
