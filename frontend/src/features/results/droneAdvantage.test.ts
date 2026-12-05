import { describe, expect, it } from 'vitest'
import { droneAdvantageSummary, totalSavingText } from './DroneAdvantageCard'
import type { CalculationResult } from './labels'

/** Форматтер ставит неразрывные пробелы; в ожиданиях — обычные. */
const plain = (s: string | null) => s?.replace(/[\u00a0\u202f]/g, ' ') ?? null

const vs = (total: number | null, time: number | null = 960, cost: number | null = -2_900) => ({
  total_saving_rub: total,
  time_saving_s: time,
  cost_saving_rub: cost,
})

describe('выгода дрона', () => {
  it('итог с простоем словами: дешевле, дороже, столько же, нет данных (не ноль)', () => {
    expect(plain(totalSavingText(vs(157_385.4)))).toBe('дешевле на 157 385 ₽')
    expect(plain(totalSavingText(vs(-2_100)))).toBe('дороже на 2 100 ₽')
    expect(plain(totalSavingText(vs(0.2)))).toBe('столько же')
    expect(plain(totalSavingText(vs(null)))).toBe('Нет данных')
  })

  it('фраза для тоста — по сравнению с автомобилем; без сравнения — нет фразы', () => {
    const result = (car: ReturnType<typeof vs> | null) =>
      ({ drone_advantage: { car, helicopter: null } }) as unknown as CalculationResult
    expect(plain(droneAdvantageSummary(result(vs(157_385))))).toBe('Дрон дешевле автомобиля на 157 385 ₽ с учётом простоя')
    expect(plain(droneAdvantageSummary(result(vs(-500))))).toBe('Дрон дороже автомобиля на 500 ₽ с учётом простоя')
    expect(plain(droneAdvantageSummary(result(null)))).toBeNull()
    expect(plain(droneAdvantageSummary(result(vs(null))))).toBeNull()
    expect(plain(droneAdvantageSummary(null))).toBeNull()
  })
})
