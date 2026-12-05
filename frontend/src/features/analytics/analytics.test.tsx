// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { viewFromPath } from '@/app/url'
import type { AnalyticsReport, FlightCargo, FlightRow } from './api'
import { ReportBody } from './AnalyticsRoute'
import { countByOutcome, datesProblem, filterFlights, outcomeFilterFrom, periodFromSearch, periodToSearch } from './display'

// ── Данные ───────────────────────────────────────────────────────────────

function cargo(ref: string, over: Partial<FlightCargo> = {}): FlightCargo {
  return {
    request_ref: ref,
    request_id: null,
    direction: 'forward',
    name: `Груз ${ref}`,
    kind: 'part',
    priority: 'routine',
    recipient_unit: null,
    order_units: 1,
    order_weight_kg: 2,
    deadline_at: '2026-12-05T12:00:00+09:00',
    causes_downtime: false,
    downtime_rate_rub_per_min: null,
    units_planned: 1,
    weight_planned_kg: 2,
    planned_delivery_at: '2026-12-04T10:20:00+09:00',
    units_delivered: 1,
    delivered_at: '2026-12-04T10:20:00+09:00',
    category: 'planned_part',
    outcome: 'delivered_on_time',
    late_s: 0,
    ...over,
  }
}

function row(id: string, code: string, outcome: FlightRow['outcome'], over: Partial<FlightRow> = {}): FlightRow {
  return {
    id,
    code,
    source: 'synthetic_archive',
    source_label: 'Демо-архив · синтетическая симуляция',
    plan_id: null,
    vehicle_id: 'drone-30',
    vehicle_name: 'Грузовой БПЛА до 30 кг',
    departure_at: '2026-12-04T10:00:00+09:00',
    origin_id: 'base',
    origin_name: 'База снабжения',
    destination_id: 'pad-north',
    destination_name: 'Площадка «Северная»',
    forward: [cargo(`№ ${code}-1`)],
    return_cargo: [],
    outcome,
    outcome_reason: 'причина',
    delivered_at: outcome === 'in_flight' ? null : '2026-12-04T10:20:00+09:00',
    ended_at: null,
    link: { state: 'online', lost_count: 0, last_position: null, last_update_at: null },
    ...over,
  }
}

const rows: FlightRow[] = [
  row('a3', 'А-03', 'in_flight', {
    link: { state: 'lost', lost_count: 1, last_position: [111.8, 60.4], last_update_at: '2026-12-05T08:51:00+09:00' },
  }),
  row('a2', 'А-02', 'late', { destination_name: 'Площадка «Восточная»' }),
  row('a1', 'А-01', 'success', {
    return_cargo: [cargo('№ А-01-2', { direction: 'return', kind: 'sample', name: 'Пробы нефти', category: 'sample' })],
  }),
]

function report(flights: FlightRow[], over: Partial<AnalyticsReport['summary']> = {}): AnalyticsReport {
  return {
    period: {
      kind: 'last_days',
      from_date: '2026-11-05',
      to_date: '2026-12-05',
      earliest_date: '2026-11-01',
      from_at: '2026-11-05T09:00:00+09:00',
      to_at: '2026-12-05T09:00:00+09:00',
      days: 30,
      clock: { now_at: '2026-12-05T09:00:00+09:00', utc_offset_min: 540, fixed: true, label: 'Часы сценария' },
      note: '',
    },
    summary: {
      flights_sent: flights.length,
      flights_finished: 2,
      flights_in_flight: 1,
      flights_success: 1,
      flights_late: 1,
      flights_failed: 0,
      flights_delivered: 2,
      flights_delivered_share: 1,
      orders_delivered: 3,
      orders_on_time: 2,
      orders_on_time_share: 2 / 3,
      returns_finished: 2,
      returns_with_cargo: 1,
      returns_with_cargo_share: 0.5,
      delivered_weight_kg: 6,
      ...over,
    },
    outcome_chart: (
      [
        ['success', 'Успешный'],
        ['late', 'С опозданием'],
        ['failed', 'Неуспешный'],
        ['in_flight', 'В пути'],
      ] as const
    ).map(([outcome, label]) => {
      const n = flights.filter((f) => f.outcome === outcome).length
      return { outcome, label, flights_count: n, share: flights.length ? n / flights.length : null }
    }),
    cargo_chart: [
      { category: 'emergency_part', label: 'Аварийные детали', orders_count: 0 },
      { category: 'planned_part', label: 'Плановые запчасти', orders_count: 2 },
      { category: 'consumable', label: 'Расходники', orders_count: 0 },
      { category: 'sample', label: 'Пробы для лаборатории', orders_count: 1 },
      { category: 'other', label: 'Другие грузы', orders_count: 0 },
    ],
    effect: {
      candidates_count: 0,
      orders_count: 0,
      waiting_saved_s: null,
      total_saving_rub: null,
      items: [],
      missing: ['аварийные заказы, доставленные дроном за период'],
      note: 'Модельная оценка, не измерение.',
    },
    flights,
    later_flights_count: 0,
  }
}

function renderReport(r: AnalyticsReport, url = '/analytics') {
  const router = createMemoryRouter(
    [
      { path: '/analytics', element: <ReportBody report={r} /> },
      { path: '/analytics/flights/:id', element: <p>Подробности рейса</p> },
    ],
    { initialEntries: [url] },
  )
  render(<RouterProvider router={router} />)
  return router
}

afterEach(cleanup)

// ── Отбор строк ──────────────────────────────────────────────────────────

describe('filterFlights', () => {
  it('фильтрует по статусу и ищет по номеру рейса, точке и заявке без учёта регистра', () => {
    expect(filterFlights(rows, 'late', '').map((r) => r.code)).toEqual(['А-02'])
    expect(filterFlights(rows, 'all', 'а-01').map((r) => r.code)).toEqual(['А-01'])
    expect(filterFlights(rows, 'all', 'восточн').map((r) => r.code)).toEqual(['А-02'])
    expect(filterFlights(rows, 'all', '№ А-01-2').map((r) => r.code)).toEqual(['А-01'])
    expect(filterFlights(rows, 'success', 'восточн')).toEqual([])
    expect(filterFlights(rows, 'all', '  ').map((r) => r.code)).toEqual(['А-03', 'А-02', 'А-01'])
  })

  it('неизвестный статус в адресе — «Все»; счётчики по статусам', () => {
    expect(outcomeFilterFrom('nope')).toBe('all')
    expect(outcomeFilterFrom('failed')).toBe('failed')
    expect(countByOutcome(rows)).toEqual({ success: 1, late: 1, failed: 0, in_flight: 1 })
  })

  it('адреса раздела', () => {
    expect(viewFromPath('/analytics')).toEqual({ kind: 'analytics' })
    expect(viewFromPath('/analytics/flights/archive-03')).toEqual({ kind: 'analyticsFlight', flightId: 'archive-03' })
  })
})

describe('период в адресе', () => {
  it('даты, сутки или 30 суток по умолчанию; фильтр и поиск не теряются', () => {
    expect(periodFromSearch(new URLSearchParams(''))).toEqual({ days: 30 })
    expect(periodFromSearch(new URLSearchParams('days=7'))).toEqual({ days: 7 })
    expect(periodFromSearch(new URLSearchParams('days=999'))).toEqual({ days: 30 })
    expect(periodFromSearch(new URLSearchParams('from=2026-11-20&to=2026-12-01&days=7'))).toEqual({
      from: '2026-11-20',
      to: '2026-12-01',
    })
    expect(periodFromSearch(new URLSearchParams('from=2026-11-20'))).toEqual({ days: 30 })
    const base = new URLSearchParams('status=late&q=%D0%90&days=7')
    expect(periodToSearch({ from: '2026-11-20', to: '2026-12-01' }, base).toString()).toBe(
      'status=late&q=%D0%90&from=2026-11-20&to=2026-12-01',
    )
    expect(periodToSearch({ days: 30 }, new URLSearchParams('from=2026-11-20&to=2026-12-01')).toString()).toBe('')
  })

  it('проверка пары дат', () => {
    expect(datesProblem('2026-11-20', '2026-12-01', '2026-12-05')).toBeNull()
    expect(datesProblem('2026-12-02', '2026-12-01', '2026-12-05')).toBe('Дата начала позже даты конца')
    expect(datesProblem('2026-12-07', '2026-12-08', '2026-12-05')).toBe('Дата начала позже часов сценария')
    expect(datesProblem('', '2026-12-01', '2026-12-05')).toBe('Укажите обе даты')
  })
})

// ── Отчёт ────────────────────────────────────────────────────────────────

describe('ReportBody', () => {
  it('показывает период, показатели и статусы словами', () => {
    renderReport(report(rows))
    expect(screen.getByText(/Все рейсы — симуляция/)).toBeTruthy()
    const kpi = screen.getByRole('region', { name: 'Сводные показатели' })
    expect(within(kpi).getByText('Успешные рейсы')).toBeTruthy()
    expect(within(kpi).getByText(/100\s%\sиз 2 завершённых/)).toBeTruthy()
    const table = screen.getByRole('table', { name: 'История рейсов дронов за период' })
    expect(within(table).getByText('С опозданием')).toBeTruthy()
    expect(within(table).getByText('В пути')).toBeTruthy()
    expect(within(table).getByText('Связь потеряна')).toBeTruthy()
    expect(within(table).getAllByText('Не планировался')).toHaveLength(2)
    // Нет фактической доставки — «Нет данных», а не прочерк.
    expect(within(table).getAllByText('Нет данных').length).toBeGreaterThan(0)
    // Круговая диаграмма: итоги словами, числа и доли от отправленных.
    const outcomes = screen.getByRole('region', { name: 'Итоги рейсов' })
    expect(within(outcomes).getByRole('img', { name: /Успешный 1, С опозданием 1, Неуспешный 0, В пути 1/ })).toBeTruthy()
    const legend = within(outcomes).getByRole('list', { name: 'Итоги рейсов' })
    expect(within(legend).getAllByRole('listitem')).toHaveLength(4)
    expect(within(legend).getByText('Неуспешный').closest('li')?.textContent).toMatch(/0\s*0\s%/)
    // Эффект без данных — с перечнем недостающего.
    expect(screen.getByText(/Не хватает сведений/)).toBeTruthy()
  })

  it('фильтр по статусу и поиск меняют строки; пустой результат объяснён', () => {
    const router = renderReport(report(rows))
    fireEvent.click(screen.getByRole('button', { name: /С опозданием/ }))
    const table = screen.getByRole('table', { name: 'История рейсов дронов за период' })
    expect(within(table).getAllByRole('row')).toHaveLength(2) // заголовок + 1
    expect(router.state.location.search).toBe('?status=late')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Южная' } })
    expect(screen.getByText('Нет рейсов, подходящих под фильтр')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр' }))
    expect(within(table).getAllByRole('row')).toHaveLength(4)
  })

  it('выбор рейса открывает подробности с сохранением фильтра', () => {
    const router = renderReport(report(rows), '/analytics?q=%D0%90-02')
    fireEvent.click(screen.getByRole('link', { name: 'Рейс А-02: подробности' }))
    expect(router.state.location.pathname).toBe('/analytics/flights/a2')
    expect(router.state.location.search).toBe('?q=%D0%90-02')
  })

  it('без рейсов: «Нет данных» вместо нулевых результатов и понятное сообщение', () => {
    renderReport(
      report([], {
        flights_finished: 0, flights_in_flight: 0, flights_success: 0, flights_late: 0, flights_delivered: 0,
        flights_delivered_share: null, orders_delivered: 0, orders_on_time: 0, orders_on_time_share: null,
        returns_finished: 0, returns_with_cargo: 0, returns_with_cargo_share: null, delivered_weight_kg: 0,
      }),
    )
    expect(screen.getByText('За период нет рейсов дронов')).toBeTruthy()
    const outcomes = screen.getByRole('region', { name: 'Итоги рейсов' })
    expect(within(outcomes).getByText('Нет данных: за период рейсов нет')).toBeTruthy()
    const kpi = screen.getByRole('region', { name: 'Сводные показатели' })
    expect(within(kpi).getAllByText('Нет данных').length).toBe(6)
  })
})
