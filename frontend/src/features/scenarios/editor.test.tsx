// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scenario } from './api'
import type { CalcInputs } from './inputs'

const saveScenario = vi.fn()
vi.mock('./api', () => ({
  saveScenario: (...args: unknown[]) => saveScenario(...args),
  mergeScenario: () => undefined,
  afterScenarioSaved: () => undefined,
}))

const { SAVE_DELAY_MS, useScenarioEditor } = await import('./useScenarioEditor')

const inputs: CalcInputs = {
  origin_id: 'base',
  destination_id: 'pad-north',
  forward: { name: 'Датчики', units: 2, weight_kg: 6, divisible: true, ready_after_min: 0 },
  return_cargo: null,
  deadline_h: 2,
  drone_id: 'drone-30',
  weather: {
    preset: 'favorable',
    temperature_c: -12,
    wind_ms: 4,
    precipitation: 'none',
    visibility_m: 10000,
    factors: { drone_speed: 1, drone_range: 1, car_speed: 1, helicopter_speed: 1 },
  },
  infrastructure: { pad_origin: 'yes', pad_destination: 'yes', charging_base: 'yes', charging_site: 'no', connectivity: 'partial' },
  vehicle_overrides: { drone: null, car: null, helicopter: null },
  downtime_applies: true,
  downtime_rate_rub_per_min: 10000,
  drone_route: 'direct',
}

const scenario = (id: string, wind = 4) =>
  ({ id, name: id, inputs: { ...inputs, weather: { ...inputs.weather, wind_ms: wind } } }) as unknown as Scenario

function setup(initial: Scenario | null) {
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(
    ({ s, orderId }: { s: Scenario | null; orderId: string }) => useScenarioEditor({ orderId, scenario: s, referenceDrone: null, presets: [] }),
    { wrapper, initialProps: { s: initial, orderId: 'ord-1' } },
  )
}

/** PUT-запросы: [расчёт, сценарий, ветер]. */
const puts = () => saveScenario.mock.calls.map(([orderId, sid, sent]) => [orderId, sid, (sent as CalcInputs).weather.wind_ms])

describe('useScenarioEditor: смена сценария при отложенной правке', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    saveScenario.mockReset()
    saveScenario.mockImplementation(async () => ({ scenarios: [] }))
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('правка старого сценария уходит сразу и для него; для нового PUT не уходит', async () => {
    const hook = setup(scenario('s-a'))
    act(() => hook.result.current.setNumber('weather.wind_ms', '9'))
    expect(saveScenario).not.toHaveBeenCalled()

    hook.rerender({ s: scenario('s-b', 6), orderId: 'ord-1' })
    expect(puts()).toEqual([['ord-1', 's-a', 9]])
    expect(hook.result.current.inputs?.weather.wind_ms).toBe(6)
    expect(hook.result.current.text('weather.wind_ms')).toBe('6')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 3)
    })
    expect(puts()).toEqual([['ord-1', 's-a', 9]])
    expect(hook.result.current.phase).toBe('idle')
  })

  it('правка, ждущая окончания идущего сохранения, уходит со своим сценарием', async () => {
    let release: (v: unknown) => void = () => undefined
    saveScenario.mockImplementationOnce(() => new Promise((r) => (release = r)))
    const hook = setup(scenario('s-a'))
    act(() => hook.result.current.setNumber('weather.wind_ms', '7'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    })
    expect(puts()).toEqual([['ord-1', 's-a', 7]])

    // Сохранение идёт; новая правка того же сценария, затем смена сценария до истечения задержки.
    act(() => hook.result.current.setNumber('weather.wind_ms', '8'))
    hook.rerender({ s: scenario('s-b', 6), orderId: 'ord-2' })
    expect(saveScenario).toHaveBeenCalledTimes(1)

    await act(async () => {
      release({ scenarios: [] })
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 3)
    })
    expect(puts()).toEqual([
      ['ord-1', 's-a', 7],
      ['ord-1', 's-a', 8],
    ])
  })

  it('появился сценарий (осторожный создан) — ничего не отправляется', async () => {
    const hook = setup(null)
    hook.rerender({ s: scenario('s-b'), orderId: 'ord-1' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 3)
    })
    expect(saveScenario).not.toHaveBeenCalled()
    expect(hook.result.current.inputs?.weather.wind_ms).toBe(4)
  })
})
