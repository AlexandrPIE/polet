import { describe, expect, it } from 'vitest'
import { NBSP } from '@/shared/lib/format'
import type { SimEvent, SimulationView } from './api'
import {
  ageNow,
  controlsFor,
  eventsNewestFirst,
  eventTimeText,
  flightChain,
  hudStatusText,
  lostBannerParts,
  requestsSignature,
  selectDisplay,
  speedupHint,
  staleLabel,
} from './display'

function makeSim(patch: Partial<SimulationView> = {}): SimulationView {
  const base: SimulationView = {
    id: 'sim-1',
    order_id: 'order-1',
    scenario_id: 'sc-1',
    plan_id: null,
    mode: 'drone',
    vehicle_id: 'drone-30',
    status: 'running',
    clock: { model_time_s: 1200, model_end_s: 4000, speedup: 60, server_time: '2026-12-05T01:00:00Z' },
    link: { state: 'online', changed_at: null, lost_at_model_s: null },
    telemetry: {
      received_at: '2026-12-05T01:00:00Z',
      model_time_s: 1200,
      age_s: 0,
      stale: false,
      position: [111.76, 60.4],
      flight_status: 'to_site',
      cycle_index: 1,
      phase: 'outbound',
      phase_progress: 0.4,
      route_fraction: 0.4,
      forward_cargo: 'in_transit',
      return_cargo: 'awaiting_ready',
      forward_delivered_units: 0,
      return_handed_over_kg: 0,
      forward_delivered_kg: 0,
    },
    planned: null,
    air_route: {
      origin_id: 'base',
      destination_id: 'pad-north',
      geometry: { type: 'LineString', coordinates: [] },
      distance_m: 11200,
      comm_segments: [],
      default_connectivity: 'partial',
      provenance: { kind: 'synthetic', source_id: 'polet-model', note: null, as_of: null },
    },
    route_geometry: {
      type: 'LineString',
      coordinates: [
        [111.77, 60.36],
        [111.75, 60.46],
      ],
    },
    start_at: null,
    cycles_count: 1,
    requests: [],
    events: [],
    created_at: '2026-12-05T00:59:00Z',
    updated_at: '2026-12-05T01:00:00Z',
  }
  return { ...base, ...patch }
}

/** Связь потеряна: телеметрия — снимок момента потери, расчётное положение ушло дальше. */
function lostSim(): SimulationView {
  const s = makeSim()
  return {
    ...s,
    clock: { ...s.clock, model_time_s: 1800 },
    link: { state: 'lost', changed_at: '2026-12-05T01:00:00Z', lost_at_model_s: 1200 },
    telemetry: { ...s.telemetry, stale: true, age_s: 10, received_at: '2026-12-05T01:00:00Z' },
    planned: { model_time_s: 1800, position: [111.755, 60.44], flight_status: 'to_site', cycle_index: 1, phase: 'outbound', route_fraction: 0.8 },
  }
}

function ev(seq: number, patch: Partial<SimEvent> = {}): SimEvent {
  return { seq, wall_time: '2026-12-05T01:00:00Z', model_time_s: seq * 60, type: 'phase_started', message: `e${seq}`, payload: {}, late: false, ...patch }
}

describe('selectDisplay', () => {
  it('связь в норме: живой маркер, расчётного положения нет', () => {
    const d = selectDisplay(makeSim())
    expect(d.lost).toBe(false)
    expect(d.vehicleState).toBe('live')
    expect(d.position).toEqual([111.76, 60.4])
    expect(d.planned).toBeNull()
    expect(d.flightStatus).toBe('to_site')
    expect(d.progress).toBeCloseTo(0.3, 6)
  })

  it('связь потеряна: маркер — последняя полученная позиция, плюс расчётное положение по плану', () => {
    const d = selectDisplay(lostSim())
    expect(d.lost).toBe(true)
    expect(d.vehicleState).toBe('stale')
    expect(d.position).toEqual([111.76, 60.4])
    expect(d.planned).toEqual({ position: [111.755, 60.44], routeFraction: 0.8 })
    // Часы модели идут, а полоса хода — по последнему полученному снимку.
    expect(d.modelTimeS).toBe(1800)
    expect(d.signalModelTimeS).toBe(1200)
    expect(d.progress).toBeCloseTo(0.3, 6)
  })

  it('после восстановления — снова актуальная позиция, без расчётного положения', () => {
    const restored = makeSim({ clock: { model_time_s: 1900, model_end_s: 4000, speedup: 60, server_time: '2026-12-05T01:01:00Z' } })
    const d = selectDisplay({ ...restored, telemetry: { ...restored.telemetry, position: [111.754, 60.445], route_fraction: 0.85 } })
    expect(d.vehicleState).toBe('live')
    expect(d.position).toEqual([111.754, 60.445])
    expect(d.planned).toBeNull()
  })

  it('нулевая длительность рейса не даёт деления на ноль', () => {
    const s = makeSim()
    expect(selectDisplay({ ...s, clock: { ...s.clock, model_end_s: 0 } }).progress).toBeNull()
  })
})

describe('тексты плашки потери связи', () => {
  it('расчёт: настенное время получения и возраст сигнала', () => {
    const parts = lostBannerParts(lostSim(), 38)
    expect(parts.title).toBe('Связь потеряна (симуляция).')
    expect(parts.detail).toMatch(/^Показана последняя полученная позиция · \d{2}:\d{2}:\d{2}$/)
    expect(parts.age).toBe(`38${NBSP}с назад`)
  })

  it('план: время сигнала по часам сценария', () => {
    const s = { ...lostSim(), start_at: '2026-12-07T09:00:00+09:00' }
    expect(lostBannerParts(s, 5).detail).toBe('Показана последняя полученная позиция · 09:20')
  })

  it('подпись устаревшего маркера', () => {
    expect(staleLabel(38.7)).toBe(`устарело · 38${NBSP}с`)
    expect(staleLabel(125)).toBe(`устарело · 2${NBSP}мин${NBSP}05${NBSP}с`)
  })

  it('HUD при потере связи говорит о связи, а не о движении', () => {
    const s = lostSim()
    expect(hudStatusText(s, selectDisplay(s))).toBe('связь потеряна')
    const live = makeSim()
    expect(hudStatusText(live, selectDisplay(live))).toBe('доставка на площадку')
  })
})

describe('ageNow', () => {
  it('возраст из ответа + прошедшее с его получения', () => {
    expect(ageNow(10, 1_000, 4_500)).toBeCloseTo(13.5, 6)
    expect(ageNow(10, 5_000, 4_000)).toBe(10)
  })
})

describe('flightChain', () => {
  it('отмечает текущее и пройденные состояния', () => {
    const chain = flightChain('arrived')
    expect(chain.map((s) => s.state)).toEqual(['done', 'done', 'done', 'current', 'todo', 'todo', 'todo'])
    expect(chain[3]!.label).toBe('Прибыл')
  })
  it('завершён — всё пройдено', () => {
    expect(flightChain('completed').at(-1)!.state).toBe('current')
    expect(flightChain('completed').slice(0, -1).every((s) => s.state === 'done')).toBe(true)
  })
  it('остановлен — отдельный последний шаг', () => {
    const chain = flightChain('stopped')
    expect(chain.at(-1)).toEqual({ status: 'stopped', label: 'Остановлен', state: 'current' })
    expect(chain.filter((s) => s.state === 'current')).toHaveLength(1)
  })
})

describe('controlsFor', () => {
  it('кнопки по статусу', () => {
    expect(controlsFor('created')).toMatchObject({ primary: 'start', restart: false })
    expect(controlsFor('running')).toMatchObject({ primary: 'pause', primaryLabel: 'Пауза', restart: true })
    expect(controlsFor('paused')).toMatchObject({ primary: 'resume', primaryLabel: 'Продолжить', restart: true })
    expect(controlsFor('completed')).toMatchObject({ primary: 'restart', restart: false })
    expect(controlsFor('stopped')).toMatchObject({ primary: 'restart', primaryLabel: 'Запустить заново' })
  })

  it('подсказка о том, когда применится ускорение', () => {
    expect(speedupHint('running', 120, 60)).toBeNull()
    expect(speedupHint('paused', 60, 60)).toBeNull()
    expect(speedupHint('paused', 120, 60)).toBe('Ускорение ×120 применится при продолжении')
    expect(speedupHint('stopped', 300, 60)).toBe('Ускорение ×300 применится при повторном запуске')
  })
})

describe('журнал', () => {
  it('новые сверху, отложенные — на месте по порядку возникновения', () => {
    const events = [ev(1), ev(2, { type: 'link_lost' }), ev(3, { late: true }), ev(4, { type: 'link_restored' })]
    expect(eventsNewestFirst(events).map((e) => e.seq)).toEqual([4, 3, 2, 1])
  })

  it('время события: расчёт — модельное, план — часы сценария', () => {
    expect(eventTimeText(ev(1, { model_time_s: 1040 }), null)).toBe('00:17:20')
    expect(eventTimeText(ev(1, { model_time_s: 1040 }), '2026-12-07T09:00:00+09:00')).toBe('09:17')
    expect(eventTimeText(ev(1, { model_time_s: 0, payload: { at: '2026-12-07T09:25:00+09:00' } }), '2026-12-07T09:00:00+09:00')).toBe('09:25')
  })

  it('подпись состава заявок меняется при смене состояния', () => {
    const a = makeSim({ requests: [{ id: 101, direction: 'forward', state: 'in_transit' }] })
    const b = makeSim({ requests: [{ id: 101, direction: 'forward', state: 'delivered' }] })
    expect(requestsSignature(a)).not.toBe(requestsSignature(b))
    expect(requestsSignature(undefined)).toBe('')
  })
})
