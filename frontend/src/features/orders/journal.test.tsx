// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspace } from '@/features/workspace/store'
import { TooltipProvider } from '@/shared/ui'
import { JournalPanel } from './JournalRoute'
import { forwardLine, pointShortName, returnLine } from './labels'

// ── Данные ───────────────────────────────────────────────────────────────

const prov = { kind: 'synthetic', source_id: 'polet-model', note: null, as_of: null }

const reference = {
  formula_version: '1.0.0',
  points: [
    { id: 'base', name: 'База снабжения и лаборатория (условная)', role: 'base' },
    { id: 'pad-north', name: 'Площадка «Северная»', role: 'site' },
    { id: 'pad-east', name: 'Площадка «Восточная»', role: 'site' },
  ],
  vehicles: [
    { id: 'drone-5', name: 'Демонстрационный БПЛА до 5 кг', mode: 'drone' },
    { id: 'pickup-4x4', name: 'Пикап 4×4', mode: 'car' },
  ],
  weather_presets: [],
  comm_zones: [],
  cargo_presets: [],
  sources: [],
  units: [],
}

function request(id: number, name: string, kg: number, origin = 'base', destination = 'pad-north') {
  return {
    id,
    version: 2,
    origin_id: origin,
    destination_id: destination,
    recipient_unit: null,
    cargo: { name, kind: 'part', units: 1, weight_kg: kg, divisible: false },
    state: 'assigned',
    provenance: prov,
  }
}

const plans = [
  {
    id: 2,
    status: 'confirmed',
    mode: 'car',
    vehicle_id: 'pickup-4x4',
    start_at: '2026-12-07T09:00:00+09:00',
    chosen: 'empty',
    forward: request(103, 'Расходные материалы', 3, 'base', 'pad-east'),
    return_request: null,
    cost_total_rub: 4128.7,
    vehicle_free_at: null,
    drone_route: null,
    simulation: null,
  },
  {
    id: 1,
    status: 'in_progress',
    mode: 'drone',
    vehicle_id: 'drone-5',
    start_at: '2026-12-07T09:00:00+09:00',
    chosen: 'with_return',
    forward: request(101, 'Датчик давления', 4),
    return_request: request(102, 'Пробы нефти', 2, 'pad-north', 'base'),
    cost_total_rub: 6500,
    vehicle_free_at: '2026-12-07T10:05:00+09:00',
    drone_route: { route: 'detour', had_choice: true },
    simulation: { id: 'sim-1', scenario_id: null, plan_id: 1, status: 'running', updated_at: '2026-12-05T01:00:00Z' },
  },
]

const brief = (status: string) => ({ status, last_forward_delivery_s: null, cost_total_rub: null, total_with_downtime_rub: null })

const orders = [
  {
    id: 'user-1',
    title: 'Мой расчёт',
    is_demo: false,
    status: 'confirmed',
    origin_id: 'base',
    destination_id: 'pad-east',
    created_at: '2026-12-05T01:00:00Z',
    updated_at: '2026-12-05T01:00:00Z',
    last_calculation: {
      scenario_id: 's-1',
      calculated_at: '2026-12-05T01:00:00Z',
      formula_version: '1.0.0',
      recommended_mode: null,
      vehicles: { drone: brief('fail'), car: brief('pass'), helicopter: brief('pass') },
      drone_route: { route: 'direct', had_choice: true },
    },
    last_simulation: null,
  },
  {
    id: 'demo-1',
    title: 'Демо-расчёт: база → площадка «Северная»',
    is_demo: true,
    status: 'calculated',
    origin_id: 'base',
    destination_id: 'pad-north',
    created_at: '2026-12-05T01:00:00Z',
    updated_at: '2026-12-05T01:00:00Z',
    last_calculation: {
      scenario_id: 's-demo',
      calculated_at: '2026-12-05T01:00:00Z',
      formula_version: '1.0.0',
      recommended_mode: 'drone',
      vehicles: { drone: brief('pass'), car: brief('pass'), helicopter: brief('pass') },
      drone_route: { route: 'direct', had_choice: false },
    },
    last_simulation: { id: 'sim-d', scenario_id: 's-demo', plan_id: null, status: 'paused', updated_at: '2026-12-05T01:00:00Z' },
  },
  {
    // Рассчитан, но не подтверждён — в журнал не попадает.
    id: 'user-2',
    title: 'Неподтверждённый расчёт',
    is_demo: false,
    status: 'calculated',
    origin_id: 'base',
    destination_id: 'pad-north',
    created_at: '2026-12-05T01:00:00Z',
    updated_at: '2026-12-05T01:00:00Z',
    last_calculation: {
      scenario_id: 's-2',
      calculated_at: '2026-12-05T01:00:00Z',
      formula_version: '1.0.0',
      recommended_mode: 'drone',
      vehicles: { drone: brief('pass'), car: brief('pass'), helicopter: brief('pass') },
      drone_route: { route: 'detour', had_choice: true },
    },
    last_simulation: null,
  },
]

const orderDetail = {
  id: 'user-1',
  title: 'Мой расчёт',
  scenarios: [{ id: 's-1', kind: 'base', inputs: { origin_id: 'base', destination_id: 'pad-east', drone_id: 'drone-30' } }],
}

// ── Подставной сервер ────────────────────────────────────────────────────

type Handler = (method: string, path: string) => { status: number; body?: unknown } | undefined

let server: Handler
const calls: string[] = []

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function defaultHandler(data: { plans?: unknown[]; orders?: unknown[] } = {}): Handler {
  return (method, path) => {
    if (method === 'GET' && path === '/api/reference') return { status: 200, body: reference }
    if (method === 'GET' && path === '/api/plans') return { status: 200, body: data.plans ?? plans }
    if (method === 'GET' && path === '/api/orders') return { status: 200, body: data.orders ?? orders }
    if (method === 'GET' && path === '/api/orders/user-1') return { status: 200, body: orderDetail }
    return undefined
  }
}

beforeEach(() => {
  calls.length = 0
  server = defaultHandler()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const path = String(input).split('?')[0]!
      calls.push(`${method} ${path}`)
      const r = server(method, path)
      return r ? json(r.status, r.body) : json(404, { error: { code: 'not_found', message: 'Не найдено', fields: [] } })
    }),
  )
  useWorkspace.setState({ draft: {}, orderId: null, dirty: false })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderJournal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const preview = vi.fn()
  const router = createMemoryRouter(
    [
      { path: '/journal', element: <JournalPanel onPreview={preview} /> },
      { path: '*', element: <p>другая страница</p> },
    ],
    { initialEntries: ['/journal'] },
  )
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  return { router, client, preview }
}

const cardOf = (title: string) => screen.getByRole('article', { name: title })

// ── Тесты ────────────────────────────────────────────────────────────────

describe('labels', () => {
  it('строки груза и короткие имена точек', () => {
    const plain = (v: string) => v.replace(/\u00a0/g, ' ')
    expect(plain(forwardLine(request(101, 'Датчик давления', 4)))).toBe('Туда · № 101 · Датчик давления · 4 кг')
    expect(plain(returnLine(request(102, 'Пробы нефти', 2.5)))).toBe('Обратно · № 102 · Пробы нефти · 2,5 кг')
    expect(returnLine(null)).toBe('Обратно · порожний')
    const pts = reference.points as never
    expect(pointShortName(pts, 'base')).toBe('База')
    expect(pointShortName(pts, 'pad-north')).toBe('Площадка «Северная»')
    expect(pointShortName(pts, null)).toBe('Нет данных')
  })
})

describe('Журнал: планы рейсов', () => {
  it('карточки планов: состояние словом, транспорт, туда и обратно, мониторинг только при симуляции', async () => {
    const { router } = renderJournal()
    const p1 = await screen.findByRole('article', { name: 'План № 1' })
    expect(within(p1).getByText('Выполняется')).toBeTruthy()
    expect(within(p1).getByText('Туда · № 101 · Датчик давления · 4 кг')).toBeTruthy()
    expect(within(p1).getByText('Обратно · № 102 · Пробы нефти · 2 кг')).toBeTruthy()
    expect(within(p1).getByText('в обход зоны без связи')).toBeTruthy()
    expect(within(p1).getByText('10:05')).toBeTruthy()

    const p2 = cardOf('План № 2')
    expect(within(p2).getByText('Подтверждён')).toBeTruthy()
    expect(within(p2).getByText('Обратно · порожний')).toBeTruthy()
    expect(within(p2).queryByText(/Маршрут дрона/)).toBeNull()
    // время освобождения неизвестно — «Нет данных», а не прочерк
    expect(within(p2).getByText('Нет данных')).toBeTruthy()
    expect(within(p2).queryByRole('button', { name: /Мониторинг/ })).toBeNull()

    fireEvent.click(within(p1).getByRole('button', { name: 'Мониторинг плана № 1' }))
    expect(router.state.location.pathname).toBe('/plans/1/monitor')
  })

  it('пусто: «Подтверждённых планов пока нет»', async () => {
    server = defaultHandler({ plans: [], orders: [] })
    renderJournal()
    expect(await screen.findByText('Подтверждённых планов пока нет')).toBeTruthy()
    expect(await screen.findByText('Подтверждённых расчётов пока нет')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Новый расчёт' })).toBeTruthy()
  })
})

describe('Журнал: расчёты', () => {
  it('демо-расчёт отмечен «Демо-пример» и без кнопки удаления; у своего расчёта она есть', async () => {
    renderJournal()
    const demo = await screen.findByRole('article', { name: orders[1]!.title })
    expect(within(demo).getByText('Демо-пример')).toBeTruthy()
    expect(within(demo).queryByRole('button', { name: /Удалить/ })).toBeNull()
    expect(within(demo).getByRole('button', { name: /Мониторинг/ })).toBeTruthy()

    const mine = cardOf('Мой расчёт')
    expect(within(mine).getByRole('button', { name: 'Удалить расчёт «Мой расчёт»' })).toBeTruthy()
    // Выбранный логистом маршрут дрона записан в журнал; у демо маршрут был единственный.
    expect(within(mine).getByText('напрямую через зону без связи')).toBeTruthy()
    expect(within(demo).getByText('единственный (напрямую)')).toBeTruthy()
    // Рассчитанный, но не подтверждённый расчёт в журнале не показывается.
    expect(screen.queryByRole('article', { name: 'Неподтверждённый расчёт' })).toBeNull()
    expect(screen.getByText('2 расчёта')).toBeTruthy()
    expect(within(mine).queryByRole('button', { name: /Мониторинг/ })).toBeNull()
    expect(within(mine).getByText('База → Площадка «Восточная»')).toBeTruthy()
    // рекомендация null — «Нет данных»
    expect(within(mine).getByText('Нет данных')).toBeTruthy()
  })

  it('«Открыть» загружает расчёт через loadOrder и ведёт на /orders/:id', async () => {
    const { router } = renderJournal()
    const mine = await screen.findByRole('article', { name: 'Мой расчёт' })
    fireEvent.click(within(mine).getByRole('button', { name: 'Открыть расчёт «Мой расчёт»' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/orders/user-1'))
    const ws = useWorkspace.getState()
    expect(ws.orderId).toBe('user-1')
    expect(ws.draft.destination_id).toBe('pad-east')
    expect(ws.dirty).toBe(false)
  })

  it('несохранённые изменения: «Открыть» сначала спрашивает', async () => {
    useWorkspace.setState({ dirty: true, orderId: null, draft: { origin_id: 'base', destination_id: 'pad-north' } })
    const { router } = renderJournal()
    const mine = await screen.findByRole('article', { name: 'Мой расчёт' })
    fireEvent.click(within(mine).getByRole('button', { name: 'Открыть расчёт «Мой расчёт»' }))
    expect(within(mine).getByText('В открытом расчёте есть несохранённые изменения')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/journal')
    fireEvent.click(within(mine).getByRole('button', { name: 'Открыть без сохранения' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/orders/user-1'))
    expect(useWorkspace.getState().orderId).toBe('user-1')
  })

  it('удаление с подтверждением убирает расчёт из списка', async () => {
    const base = defaultHandler()
    let deleted = false
    server = (method, path) => {
      if (method === 'DELETE' && path === '/api/orders/user-1') {
        deleted = true
        return { status: 204 }
      }
      if (method === 'GET' && path === '/api/orders') return { status: 200, body: deleted ? [orders[1]] : orders }
      return base(method, path)
    }
    renderJournal()
    const mine = await screen.findByRole('article', { name: 'Мой расчёт' })
    fireEvent.click(within(mine).getByRole('button', { name: 'Удалить расчёт «Мой расчёт»' }))
    expect(within(mine).getByText('Удалить расчёт «Мой расчёт»?')).toBeTruthy()
    fireEvent.click(within(mine).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Мой расчёт' })).toBeNull())
    expect(calls).toContain('DELETE /api/orders/user-1')
  })

  it('ответ 409 при удалении показывается у карточки, расчёт остаётся', async () => {
    const base = defaultHandler()
    server = (method, path) =>
      method === 'DELETE'
        ? { status: 409, body: { error: { code: 'conflict', message: 'Демо-расчёт удалить нельзя', fields: [] } } }
        : base(method, path)
    renderJournal()
    const mine = await screen.findByRole('article', { name: 'Мой расчёт' })
    fireEvent.click(within(mine).getByRole('button', { name: 'Удалить расчёт «Мой расчёт»' }))
    fireEvent.click(within(mine).getByRole('button', { name: 'Удалить' }))
    expect(await within(mine).findByText('Демо-расчёт удалить нельзя')).toBeTruthy()
    expect(cardOf('Мой расчёт')).toBeTruthy()
  })

  it('наведение и фокус на карточке передают её маршрут для подсветки на карте', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { preview } = renderJournal()
      const p1 = await screen.findByRole('article', { name: 'План № 1' })
      fireEvent.mouseEnter(p1)
      await vi.advanceTimersByTimeAsync(200)
      expect(preview).toHaveBeenLastCalledWith({ originId: 'base', destinationId: 'pad-north', mode: 'drone' })
      fireEvent.mouseLeave(p1)
      await vi.advanceTimersByTimeAsync(200)
      expect(preview).toHaveBeenLastCalledWith(null)
      fireEvent.focus(within(cardOf('План № 2')).getByRole('button', { name: 'Открыть план № 2' }))
      await vi.advanceTimersByTimeAsync(200)
      expect(preview).toHaveBeenLastCalledWith({ originId: 'base', destinationId: 'pad-east', mode: 'car' })
    } finally {
      vi.useRealTimers()
    }
  })
})
