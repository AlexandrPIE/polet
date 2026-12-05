import { beforeEach, describe, expect, it } from 'vitest'
import { demoDraft, useWorkspace, type Defaults, type OrderDetail } from './store'

const defaults = {
  origin_id: 'base',
  destination_id: 'pad-north',
  drone_id: 'drone-30',
  plan_drone_id: 'drone-5',
  weather_preset: 'favorable',
  downtime_rate_rub_per_min: 10000,
  deadline_h: 2,
  simulation_speedup: 60,
  simulation_speedups: [30, 60, 120, 300],
  road_snap_max_m: 500,
  osrm_timeout_s: 6,
  near_limit_ratio: 0.8,
  air_waypoints: [],
  provenance: { kind: 'synthetic', source_id: null, note: null, as_of: null },
} satisfies Defaults

const initial = useWorkspace.getState()

beforeEach(() => {
  useWorkspace.setState(initial, true)
  useWorkspace.getState().resetPlan()
})

const s = () => useWorkspace.getState()

describe('срез расчёта', () => {
  it('справочники заполняют пустые поля и не ставят «несохранённые изменения»', () => {
    s().applyDefaults(defaults)
    expect(s().draft.origin_id).toBe('base')
    expect(s().draft.destination_id).toBe('pad-north')
    expect(s().draft.drone_id).toBe('drone-30')
    expect(s().dirty).toBe(false)
    // Уже заполненное поле не перетирается
    s().setDraft({ destination_id: 'pad-east' })
    s().applyDefaults(defaults)
    expect(s().draft.destination_id).toBe('pad-east')
  })

  it('setDraft сливает по верхнему уровню и ставит dirty только при изменении', () => {
    s().setDraft({ origin_id: 'base' })
    expect(s().dirty).toBe(true)
    s().markSaved('ord-1')
    expect(s().dirty).toBe(false)
    expect(s().orderId).toBe('ord-1')
    s().setDraft({ origin_id: 'base' })
    expect(s().dirty).toBe(false)
    s().setDraft({ forward: { name: 'Запчасти', units: 2, weight_kg: 6, divisible: true, ready_after_min: 0 } })
    expect(s().dirty).toBe(true)
    expect(s().draft.origin_id).toBe('base')
    expect(s().draft.forward?.weight_kg).toBe(6)
  })

  it('setDraft({ forward }) не меняет пункты и транспорт (ключ анимации стоит)', () => {
    s().setDraft({ origin_id: 'base', destination_id: 'pad-north' })
    s().setSelectedMode('car')
    const before = [s().draft.origin_id, s().draft.destination_id, s().selectedMode]
    s().setDraft({ forward: { weight_kg: 12 } })
    s().setDraft({ return_cargo: { name: 'Проба нефти', weight_kg: 3 } })
    expect([s().draft.origin_id, s().draft.destination_id, s().selectedMode]).toEqual(before)
  })

  it('loadOrder берёт входы базового сценария', () => {
    const detail = {
      id: 'ord-7',
      title: 'Датчики на «Северную»',
      is_demo: false,
      status: 'calculated',
      created_at: '2026-12-05T09:00:00+09:00',
      updated_at: '2026-12-05T09:00:00+09:00',
      last_simulation: null,
      scenarios: [
        {
          id: 'sc-2',
          kind: 'cautious',
          name: 'Осторожный',
          inputs: { origin_id: 'base', destination_id: 'pad-far' },
          result: null,
          result_matches_inputs: false,
          formula_version: null,
          calculated_at: null,
          updated_at: '2026-12-05T09:00:00+09:00',
        },
        {
          id: 'sc-1',
          kind: 'base',
          name: 'Базовый',
          inputs: { origin_id: 'base', destination_id: 'pad-east', deadline_h: 3 },
          result: null,
          result_matches_inputs: false,
          formula_version: null,
          calculated_at: null,
          updated_at: '2026-12-05T09:00:00+09:00',
        },
      ],
    } satisfies OrderDetail
    s().setDraft({ destination_id: 'pad-west' })
    s().loadOrder(detail)
    expect(s().orderId).toBe('ord-7')
    expect(s().draft.destination_id).toBe('pad-east')
    expect(s().draft.deadline_h).toBe(3)
    expect(s().dirty).toBe(false)
  })

  it('resetToDemo — новый расчёт со значениями по умолчанию', () => {
    s().applyDefaults(defaults)
    s().setDraft({ destination_id: 'pad-west', deadline_h: 9 })
    s().markSaved('ord-1')
    s().resetToDemo()
    expect(s().draft).toEqual(demoDraft(defaults))
    expect(s().orderId).toBeNull()
    expect(s().dirty).toBe(false)
  })

  it('setSelectedMode', () => {
    s().setSelectedMode('helicopter')
    expect(s().selectedMode).toBe('helicopter')
  })
})

describe('срез плана', () => {
  it('ключ подтверждения меняется только при изменении выбора', () => {
    s().setPlan({ forwardRequestId: 101 })
    const k1 = s().confirmKey
    s().setPlan({ forwardRequestId: 101 })
    expect(s().confirmKey).toBe(k1)
    s().setPlan({ returnChoice: { kind: 'request', id: 102, version: 1 } })
    const k2 = s().confirmKey
    expect(k2).not.toBe(k1)
    // Тот же выбор повторно (повтор запроса) — тот же ключ
    s().setPlan({ returnChoice: { kind: 'request', id: 102, version: 1 } })
    expect(s().confirmKey).toBe(k2)
    s().setPlan({ startAt: '2026-12-05T09:10:00+09:00' })
    expect(s().confirmKey).not.toBe(k2)
  })

  it('resetPlan возвращает порожний возврат и новый ключ', () => {
    s().setPlan({ forwardRequestId: 101, returnChoice: { kind: 'request', id: 102, version: 1 }, planMode: 'car' })
    const k = s().confirmKey
    s().resetPlan(103)
    expect(s().forwardRequestId).toBe(103)
    expect(s().returnChoice).toEqual({ kind: 'empty' })
    expect(s().planMode).toBe('drone')
    expect(s().planScenario).toBeNull()
    expect(s().startAt).toBeNull()
    expect(s().confirmKey).not.toBe(k)
  })

  it('срез плана не трогает черновик расчёта', () => {
    s().setDraft({ destination_id: 'pad-east' })
    s().setPlan({ forwardRequestId: 101 })
    expect(s().draft.destination_id).toBe('pad-east')
  })
})
