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
  simulation_speedup: 120,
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
  it('новый расчёт не запоминает пункты А и Б: после перезагрузки — пункты справочника', () => {
    const persisted = () => useWorkspace.persist.getOptions().partialize!(s()) as { draft: Record<string, unknown> }
    s().applyDefaults(defaults)
    s().setDraft({ destination_id: 'pad-east', drone_id: 'drone-10' })
    expect(persisted().draft).not.toHaveProperty('origin_id')
    expect(persisted().draft).not.toHaveProperty('destination_id')
    expect(persisted().draft).not.toHaveProperty('infrastructure')
    expect(persisted().draft.drone_id).toBe('drone-10')
    // Ставка справочника не сохраняется (подставится заново), введённая пользователем — сохраняется.
    expect(persisted().draft).not.toHaveProperty('downtime_rate_rub_per_min')
    s().setDraft({ downtime_rate_rub_per_min: 500 })
    expect(persisted().draft.downtime_rate_rub_per_min).toBe(500)
    // Открытый сохранённый расчёт сохраняет черновик целиком.
    useWorkspace.setState({ orderId: 'o-1' })
    expect(persisted().draft.destination_id).toBe('pad-east')
  })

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
    expect(s().orderVersion).toBe('2026-12-05T09:00:00+09:00')
    // Сохранение запоминает новую версию; новый расчёт её сбрасывает
    s().markSaved('ord-7', '2026-12-05T09:05:00+09:00')
    expect(s().orderVersion).toBe('2026-12-05T09:05:00+09:00')
    s().detachOrder()
    expect(s().orderVersion).toBeNull()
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

  const infra = { pad_origin: 'yes', pad_destination: 'no', charging_base: 'yes', charging_site: 'no', connectivity: 'full' } as const

  it('смена пункта сбрасывает инфраструктуру к справочнику (null), прочие правки — нет', () => {
    s().fillDraft({ origin_id: 'base', destination_id: 'pad-north', infrastructure: { ...infra } })
    s().setDraft({ deadline_h: 5 })
    expect(s().draft.infrastructure).toEqual(infra)
    s().setDraft({ destination_id: 'pad-north' })
    expect(s().draft.infrastructure).toEqual(infra)
    s().setDraft({ destination_id: 'pad-east' })
    expect(s().draft.infrastructure).toBeNull()
    // Явно переданная инфраструктура вместе с пунктом сохраняется
    s().setDraft({ origin_id: 'pad-west', infrastructure: { ...infra } })
    expect(s().draft.infrastructure).toEqual(infra)
  })

  it('смена пункта возвращает маршрут дрона к прямому; другие правки выбор не трогают', () => {
    s().fillDraft({ origin_id: 'base', destination_id: 'pad-north' })
    s().setDraft({ drone_route: 'detour' })
    s().setDraft({ deadline_h: 3 })
    expect(s().draft.drone_route).toBe('detour')
    s().setDraft({ destination_id: 'pad-east' })
    expect(s().draft.drone_route).toBeNull()
  })

  it('fillDraft дополняет без «несохранённых изменений»', () => {
    s().fillDraft({ deadline_h: 2, infrastructure: { ...infra } })
    expect(s().draft.deadline_h).toBe(2)
    expect(s().dirty).toBe(false)
  })

  it('detachOrder: открытый расчёт становится новым с несохранёнными изменениями', () => {
    s().setDraft({ deadline_h: 4 })
    s().markSaved('ord-3')
    s().detachOrder()
    expect(s().orderId).toBeNull()
    expect(s().dirty).toBe(true)
    expect(s().draft.deadline_h).toBe(4)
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
