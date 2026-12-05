import { describe, expect, it } from 'vitest'
import { droneAdvantageSummary, savingText } from './DroneAdvantageCard'
import type { CalculationResult } from './labels'

/** Форматтер ставит неразрывные пробелы; в ожиданиях — обычные. */
const plain = (s: string | null) => s?.replace(/[  ]/g, ' ') ?? null

const vs = (cost: number | null = -2_929, downtime: number | null = 160_000, time: number | null = 960) => ({
  total_saving_rub: cost === null || downtime === null ? null : cost + downtime,
  time_saving_s: time,
  cost_saving_rub: cost,
  downtime_saving_rub: downtime,
})

const result = (car: ReturnType<typeof vs> | null, applies = true) =>
  ({ drone_advantage: { car, helicopter: null }, resolved: { downtime_applies: applies } }) as unknown as CalculationResult

describe('выгода дрона', () => {
  it('разность словами: дешевле, дороже, столько же, нет данных (не ноль)', () => {
    expect(plain(savingText(157_385.4))).toBe('дешевле на 157 385 ₽')
    expect(plain(savingText(-2_100))).toBe('дороже на 2 100 ₽')
    expect(plain(savingText(160_000, 'меньше', 'больше'))).toBe('меньше на 160 000 ₽')
    expect(plain(savingText(0.2))).toBe('столько же')
    expect(plain(savingText(null))).toBe('Нет данных')
  })

  it('фраза для тоста: доставка и простой отдельно; без сравнения — нет фразы', () => {
    expect(plain(droneAdvantageSummary(result(vs())))).toBe(
      'Доставка дроном дороже автомобиля на 2 929 ₽; потери от простоя меньше на 160 000 ₽',
    )
    expect(plain(droneAdvantageSummary(result(vs(500, 0))))).toBe('Доставка дроном дешевле автомобиля на 500 ₽')
    expect(plain(droneAdvantageSummary(result(vs(0, 1_000))))).toBe('Потери от простоя меньше на 1 000 ₽')
    // без простоя — только доставка
    expect(plain(droneAdvantageSummary(result(vs(-2_929, 0), false)))).toBe('Доставка дроном дороже автомобиля на 2 929 ₽')
    expect(plain(droneAdvantageSummary(result(null)))).toBeNull()
    expect(plain(droneAdvantageSummary(result(vs(null, null))))).toBeNull()
    expect(plain(droneAdvantageSummary(null))).toBeNull()
  })
})
