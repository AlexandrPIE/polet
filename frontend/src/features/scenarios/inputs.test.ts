import { describe, expect, it } from 'vitest'
import {
  applyEdit,
  applyPreset,
  differenceFor,
  provenanceKey,
  resetOverride,
  rowProvenance,
  toCalcInputs,
  type CalcInputs,
  type WeatherPreset,
} from './inputs'

const inputs: CalcInputs = {
  origin_id: 'base',
  destination_id: 'pad-north',
  forward: { name: 'Датчики', units: 2, weight_kg: 6, divisible: true, ready_after_min: 0 },
  return_cargo: { name: 'Проба', units: 1, weight_kg: 3, ready_after_min: 40, divisible: false },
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

const ctx = { referenceTariffs: { fixed_rub: 2800, per_km_rub: 160, per_hour_rub: 1500 } }

describe('toCalcInputs', () => {
  it('полный черновик — копия', () => {
    const out = toCalcInputs(inputs)
    expect(out).toEqual(inputs)
    expect(out).not.toBe(inputs)
  })

  it('неполный черновик — null', () => {
    expect(toCalcInputs({ ...inputs, weather: null })).toBeNull()
    expect(toCalcInputs({ ...inputs, forward: { name: 'x' } })).toBeNull()
    expect(toCalcInputs(null)).toBeNull()
  })

  it('без обратного груза — допустимо', () => {
    expect(toCalcInputs({ ...inputs, return_cargo: null })?.return_cargo).toBeNull()
  })
})

describe('applyEdit', () => {
  it('значение погоды делает сценарий погоды «Своя»', () => {
    const out = applyEdit(inputs, 'weather.wind_ms', 9, ctx)
    expect(out.weather.wind_ms).toBe(9)
    expect(out.weather.preset).toBe('custom')
    expect(inputs.weather.wind_ms).toBe(4)
  })

  it('коэффициент погоды', () => {
    const out = applyEdit(inputs, 'weather.factors.drone_range', 0.8, ctx)
    expect(out.weather.factors).toEqual({ drone_speed: 1, drone_range: 0.8, car_speed: 1, helicopter_speed: 1 })
  })

  it('зарядка, груз, готовность обратного', () => {
    expect(applyEdit(inputs, 'infrastructure.charging_site', 'yes', ctx).infrastructure.charging_site).toBe('yes')
    expect(applyEdit(inputs, 'forward.weight_kg', 12, ctx).forward.weight_kg).toBe(12)
    expect(applyEdit(inputs, 'return_cargo.ready_after_min', 5, ctx).return_cargo?.ready_after_min).toBe(5)
  })

  it('обратного груза нет — правка его полей не создаёт его', () => {
    const none = { ...inputs, return_cargo: null }
    expect(applyEdit(none, 'return_cargo.weight_kg', 2, ctx).return_cargo).toBeNull()
  })

  it('скорость дрона: переопределение и сброс к справочнику', () => {
    const out = applyEdit(inputs, 'vehicle_overrides.drone.speed_kmh', 70, ctx)
    expect(out.vehicle_overrides.drone).toEqual({ speed_kmh: 70, tariffs: null })
    expect(applyEdit(out, 'vehicle_overrides.drone.speed_kmh', null, ctx).vehicle_overrides.drone).toBeNull()
    expect(resetOverride(out, 'speed').vehicle_overrides.drone).toBeNull()
  })

  it('тариф: недостающие тарифы — из справочника; пустой — тарифа нет', () => {
    const out = applyEdit(inputs, 'vehicle_overrides.drone.tariffs.per_km_rub', 200, ctx)
    expect(out.vehicle_overrides.drone).toEqual({ speed_kmh: null, tariffs: { fixed_rub: 2800, per_km_rub: 200, per_hour_rub: 1500 } })
    const none = applyEdit(out, 'vehicle_overrides.drone.tariffs.fixed_rub', null, ctx)
    expect(none.vehicle_overrides.drone?.tariffs?.fixed_rub).toBeNull()
    expect(resetOverride(none, 'tariffs').vehicle_overrides.drone).toBeNull()
  })
})

describe('applyPreset', () => {
  const presets: WeatherPreset[] = [
    {
      id: 'cautious',
      name: 'Осторожный',
      weather: {
        preset: 'cautious',
        temperature_c: -27,
        wind_ms: 9,
        precipitation: 'light',
        visibility_m: 3000,
        factors: { drone_speed: 0.9, drone_range: 0.8, car_speed: 0.8, helicopter_speed: 0.95 },
      },
      provenance: { kind: 'synthetic', source_id: null, note: null, as_of: null },
    },
  ]

  it('значения и коэффициенты из справочника', () => {
    expect(applyPreset(inputs, 'cautious', presets).weather).toEqual(presets[0]!.weather)
  })

  it('«Своя» оставляет значения', () => {
    const out = applyPreset(inputs, 'custom', presets)
    expect(out.weather).toEqual({ ...inputs.weather, preset: 'custom' })
  })
})

describe('differenceFor', () => {
  it('различие по пути поля', () => {
    const d = differenceFor([{ path: 'weather.temperature_c', a: -12, b: -27 }], 'weather.temperature_c')
    expect(d).toEqual({ a: { kind: 'value', value: -12 }, b: { kind: 'value', value: -27 } })
    expect(differenceFor([{ path: 'weather.temperature_c', a: -12, b: -27 }], 'weather.wind_ms')).toBeNull()
  })

  it('различие объекта целиком: значение вложенного поля и «объекта нет»', () => {
    const diffs = [{ path: 'vehicle_overrides.drone', a: null, b: { speed_kmh: 70, tariffs: null } }]
    expect(differenceFor(diffs, 'vehicle_overrides.drone.speed_kmh')).toEqual({
      a: { kind: 'absent', at: 'vehicle_overrides.drone' },
      b: { kind: 'value', value: 70 },
    })
    // Тарифы не переопределены ни там, ни там — различия у поля тарифа нет.
    expect(differenceFor(diffs, 'vehicle_overrides.drone.tariffs.fixed_rub')).toEqual({
      a: { kind: 'absent', at: 'vehicle_overrides.drone' },
      b: { kind: 'absent', at: 'vehicle_overrides.drone.tariffs' },
    })
  })

  it('одинаковое вложенное значение — различия у поля нет', () => {
    const diffs = [{ path: 'return_cargo', a: { weight_kg: 3, ready_after_min: 40 }, b: { weight_kg: 3, ready_after_min: 10 } }]
    expect(differenceFor(diffs, 'return_cargo.weight_kg')).toBeNull()
    expect(differenceFor(diffs, 'return_cargo.ready_after_min')).not.toBeNull()
  })
})

describe('происхождение', () => {
  it('ключи provenance_map', () => {
    expect(provenanceKey('return_cargo.ready_after_min')).toBe('return_cargo.ready_s')
    expect(provenanceKey('vehicle_overrides.drone.tariffs.fixed_rub')).toBe('vehicles.drone.tariffs.fixed_rub')
    expect(provenanceKey('weather.wind_ms')).toBe('weather.wind_ms')
  })

  it('«ввод» важнее модели', () => {
    const synthetic = { kind: 'synthetic' as const, source_id: null, note: null, as_of: null }
    const user = { kind: 'user_input' as const, source_id: null, note: null, as_of: null }
    expect(rowProvenance({ 'weather.temperature_c': synthetic, 'weather.wind_ms': user }, ['weather.temperature_c', 'weather.wind_ms'])).toBe(user)
    expect(rowProvenance(null, ['weather.wind_ms'])).toBeNull()
  })
})
