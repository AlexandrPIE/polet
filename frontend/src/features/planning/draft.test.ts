import { describe, expect, it } from 'vitest'
import type { Schema } from '@/api/client'
import type { OrderDraft } from '@/features/workspace/store'
import { buildCalcInputs, completionPatch, defaultInfrastructure, droneRouteOf, droneRoutePatch, EMPTY_OVERRIDES } from './draft'

type Reference = Schema<'Reference'>
type AirRoute = Schema<'AirRoute'>
type Point = Schema<'Point'>

const point = (id: string, pad: Point['pad'], charging: Point['charging']) => ({ id, pad, charging }) as unknown as Point

const points = [point('base', 'yes', 'yes'), point('pad-north', 'yes', 'no'), point('pad-far', 'no', 'unknown')]

const favorable = {
  temperature_c: -12,
  wind_ms: 4,
  precipitation: 'none',
  visibility_m: 10000,
  factors: { drone_speed: 1, drone_range: 1, car_speed: 1, helicopter_speed: 1 },
}

const reference = {
  defaults: {
    origin_id: 'base',
    destination_id: 'pad-north',
    drone_id: 'drone-30',
    weather_preset: 'favorable',
    downtime_rate_rub_per_min: 10000,
    deadline_h: 2,
  },
  points,
  weather_presets: [
    { id: 'favorable', weather: favorable },
    { id: 'adverse', weather: { ...favorable, wind_ms: 15 } },
  ],
  cargo_presets: [
    { direction: 'return', name: 'Проба нефти' },
    { direction: 'forward', name: 'Датчики и комплектующие' },
  ],
} as unknown as Reference

const air = (origin_id: string, destination_id: string, connectivity = 'partial') =>
  ({ origin_id, destination_id, default_connectivity: connectivity }) as unknown as AirRoute

/** Полный черновик: справочник + груз. */
function completeDraft(extra: Partial<OrderDraft> = {}): OrderDraft {
  const patch = completionPatch({}, reference, air('base', 'pad-north'))
  const draft: OrderDraft = { ...patch, ...extra }
  draft.forward = { ...draft.forward!, weight_kg: 6, units: 2, ...(extra.forward ?? {}) }
  return draft
}

describe('completionPatch', () => {
  it('заполняет пустой черновик значениями справочника', () => {
    const patch = completionPatch({}, reference, air('base', 'pad-north'))
    expect(patch.origin_id).toBe('base')
    expect(patch.destination_id).toBe('pad-north')
    expect(patch.drone_id).toBe('drone-30')
    expect(patch.deadline_h).toBe(2)
    expect(patch.weather).toEqual({ ...favorable, preset: 'favorable' })
    expect(patch.vehicle_overrides).toEqual(EMPTY_OVERRIDES)
    expect(patch.forward).toEqual({ name: 'Датчики и комплектующие', units: 1, weight_kg: null, divisible: true, ready_after_min: 0 })
    expect(patch.return_cargo).toBeNull()
    expect(patch.downtime_applies).toBe(true)
    expect(patch.downtime_rate_rub_per_min).toBe(10000)
    expect(patch.infrastructure).toEqual({
      pad_origin: 'yes',
      pad_destination: 'yes',
      charging_base: 'yes',
      charging_site: 'no',
      connectivity: 'partial',
    })
  })

  it('не трогает заданное пользователем; очищенное поле не заполняет заново', () => {
    const draft = completeDraft({ forward: { name: 'Манометр', weight_kg: null, units: 3, divisible: false, ready_after_min: 15 } })
    expect(completionPatch(draft, reference, air('base', 'pad-north'))).toEqual({})
  })

  it('неизвестная ставка простоя (null) остаётся неизвестной', () => {
    const draft = completeDraft({ downtime_rate_rub_per_min: null })
    expect(completionPatch(draft, reference, air('base', 'pad-north'))).toEqual({})
  })

  it('инфраструктура — только для ответа воздушного маршрута той же пары точек', () => {
    const draft = { ...completeDraft(), destination_id: 'pad-far', infrastructure: null }
    expect(completionPatch(draft, reference, air('base', 'pad-north')).infrastructure).toBeUndefined()
    expect(completionPatch(draft, reference, air('base', 'pad-far', 'unknown')).infrastructure).toEqual({
      pad_origin: 'yes',
      pad_destination: 'no',
      charging_base: 'yes',
      charging_site: 'unknown',
      connectivity: 'unknown',
    })
  })
})

describe('defaultInfrastructure', () => {
  it('без маршрута или для другой пары — null', () => {
    expect(defaultInfrastructure(points[0]!, points[1]!, null)).toBeNull()
    expect(defaultInfrastructure(points[0]!, points[1]!, air('base', 'pad-far'))).toBeNull()
  })
})

describe('buildCalcInputs', () => {
  it('полный черновик → CalcInputs', () => {
    const r = buildCalcInputs(completeDraft())
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.inputs.forward.weight_kg).toBe(6)
      expect(r.inputs.downtime_rate_rub_per_min).toBe(10000)
    }
  })

  it('пустой вес, ноль, дробное количество — не запрос', () => {
    for (const forward of [{ weight_kg: null }, { weight_kg: 0 }, { weight_kg: -3 }, { units: 1.5 }, { units: 0 }, { ready_after_min: -1 }]) {
      const draft = completeDraft()
      draft.forward = { ...draft.forward!, ...forward }
      const r = buildCalcInputs(draft)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.issues.some((i) => i.startsWith('forward.'))).toBe(true)
    }
  })

  it('срок не больше нуля и пустое название груза — не запрос', () => {
    expect(buildCalcInputs(completeDraft({ deadline_h: 0 })).ok).toBe(false)
    const draft = completeDraft()
    draft.forward = { ...draft.forward!, name: '   ' }
    expect(buildCalcInputs(draft).ok).toBe(false)
  })

  it('совпадающие пункты — не запрос, с признаком samePoints', () => {
    const r = buildCalcInputs(completeDraft({ destination_id: 'base' }))
    expect(r).toMatchObject({ ok: false, samePoints: true })
  })

  it('нет погоды или инфраструктуры — ждём справочник', () => {
    const r = buildCalcInputs({ ...completeDraft(), infrastructure: null })
    expect(r).toMatchObject({ ok: false, awaitingReference: true })
  })

  it('простоя нет — ставка не отправляется; ставка неизвестна — null', () => {
    const off = buildCalcInputs(completeDraft({ downtime_applies: false, downtime_rate_rub_per_min: 10000 }))
    expect(off.ok && off.inputs.downtime_rate_rub_per_min).toBeNull()
    const unknown = buildCalcInputs(completeDraft({ downtime_rate_rub_per_min: null }))
    expect(unknown.ok).toBe(true)
    expect(unknown.ok && unknown.inputs.downtime_rate_rub_per_min).toBeNull()
  })
})

describe('маршрут дрона: напрямую или в обход зон без связи', () => {
  const infra = { pad_origin: 'yes', pad_destination: 'yes', charging_base: 'yes', charging_site: 'no', connectivity: 'partial' } as const
  const withDetour = { ...air('base', 'pad-north', 'partial'), detour: air('base', 'pad-north', 'full') } as AirRoute

  it('связь по умолчанию — по выбранному маршруту; без обхода — по прямому', () => {
    expect(droneRouteOf(withDetour, 'detour')).toBe(withDetour.detour)
    expect(droneRouteOf(withDetour, null)).toBe(withDetour)
    expect(droneRouteOf(air('base', 'pad-north'), 'detour').default_connectivity).toBe('partial')
    expect(defaultInfrastructure(points[0]!, points[1]!, withDetour, 'detour')?.connectivity).toBe('full')
    expect(defaultInfrastructure(points[0]!, points[1]!, withDetour)?.connectivity).toBe('partial')
  })

  it('выбор ветки меняет связь по умолчанию, но не связь, заданную пользователем', () => {
    expect(droneRoutePatch(infra, withDetour, null, 'detour')).toEqual({
      drone_route: 'detour',
      infrastructure: { ...infra, connectivity: 'full' },
    })
    expect(droneRoutePatch({ ...infra, connectivity: 'full' }, withDetour, 'detour', 'direct')).toEqual({
      drone_route: 'direct',
      infrastructure: infra,
    })
    expect(droneRoutePatch({ ...infra, connectivity: 'unknown' }, withDetour, null, 'detour')).toEqual({ drone_route: 'detour' })
  })

  it('по умолчанию — в обход, если прямой пересекает зону без связи; выбор пользователя не трогается', () => {
    const patch = completionPatch({}, reference, withDetour)
    expect(patch.drone_route).toBe('detour')
    expect(patch.infrastructure?.connectivity).toBe('full')
    expect(completionPatch({}, reference, air('base', 'pad-north')).drone_route).toBe('direct')
    const chosen = completionPatch({ drone_route: 'direct' }, reference, withDetour)
    expect(chosen.drone_route).toBeUndefined()
    expect(chosen.infrastructure?.connectivity).toBe('partial')
    // Без маршрута (ещё не загружен) выбор не заполняется — вместе со связью, позже
    expect(completionPatch({}, reference, null).drone_route).toBeUndefined()
  })

  it('черновик без выбора уходит в расчёт как «напрямую»', () => {
    const built = buildCalcInputs(completeDraft())
    expect(built.ok && built.inputs.drone_route).toBe('direct')
    const detour = buildCalcInputs(completeDraft({ drone_route: 'detour' }))
    expect(detour.ok && detour.inputs.drone_route).toBe('detour')
  })
})
