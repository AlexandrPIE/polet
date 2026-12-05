import { describe, expect, it } from 'vitest'
import {
  formatAt,
  formatAtDate,
  formatClockAt,
  formatDeadlineDelta,
  MINUS,
  NBSP,
  NO_DATA,
  formatAge,
  formatClock,
  formatCoords,
  formatDate,
  formatDistance,
  formatKm,
  formatDuration,
  formatHours,
  formatMass,
  formatMeters,
  formatMinutes,
  formatModelTime,
  formatNumber,
  formatPercent,
  formatRub,
  formatRubDelta,
  formatRubPerMin,
  formatSpeed,
  formatTariff,
  formatTemperature,
  formatText,
  formatUnits,
  formatVisibility,
  formatWind,
  plural,
} from './format'

/** Пишем ожидания с обычными пробелами, сравниваем с неразрывными. */
const n = (s: string) => s.replaceAll(' ', NBSP).replaceAll('-', MINUS)

describe('«Нет данных» вместо отсутствующего значения', () => {
  const fns = [
    formatNumber,
    formatRub,
    formatRubPerMin,
    formatDuration,
    formatMinutes,
    formatHours,
    formatAge,
    formatModelTime,
    formatDistance,
    formatMeters,
    formatMass,
    formatUnits,
    formatSpeed,
    formatPercent,
    formatTemperature,
    formatWind,
    formatVisibility,
  ] as const
  it.each(fns.map((f) => [f.name, f] as const))('%s(null | undefined | NaN | ∞)', (_, f) => {
    expect(f(null)).toBe(NO_DATA)
    expect(f(undefined)).toBe(NO_DATA)
    expect(f(Number.NaN)).toBe(NO_DATA)
    expect(f(Number.POSITIVE_INFINITY)).toBe(NO_DATA)
  })
  it('ноль — это значение, а не «Нет данных»', () => {
    expect(formatRub(0)).toBe(n('0 ₽'))
    expect(formatDuration(0)).toBe(n('0 мин'))
    expect(formatDistance(0)).toBe(n('0,0 км'))
  })
  it('даты, координаты, текст', () => {
    expect(formatClock(null)).toBe(NO_DATA)
    expect(formatClock('не дата')).toBe(NO_DATA)
    expect(formatDate(undefined)).toBe(NO_DATA)
    expect(formatCoords(60.1, null)).toBe(NO_DATA)
    expect(formatText(null)).toBe(NO_DATA)
    expect(formatText('  ')).toBe(NO_DATA)
    expect(formatText('Проба нефти')).toBe('Проба нефти')
  })
})

describe('formatNumber', () => {
  it('разряды неразрывным пробелом, запятая — десятичный разделитель', () => {
    expect(formatNumber(8115)).toBe(n('8 115'))
    expect(formatNumber(1234567.891, { maxFraction: 2 })).toBe(n('1 234 567,89'))
    expect(formatNumber(999)).toBe('999')
    expect(formatNumber(11.25, { maxFraction: 1 })).toBe('11,3')
    expect(formatNumber(2.5, { maxFraction: 2 })).toBe('2,5')
    expect(formatNumber(3, { minFraction: 1 })).toBe('3,0')
  })
  it('минус типографский, −0 не бывает', () => {
    expect(formatNumber(-157072)).toBe(n('-157 072'))
    expect(formatNumber(-0.2)).toBe('0')
    expect(formatNumber(5, { signed: true })).toBe('+5')
  })
  it('в результате нет обычных пробелов', () => {
    expect(formatRub(1_000_000)).not.toContain(' ')
    expect(formatDuration(4320)).not.toContain(' мин')
  })
})

describe('деньги', () => {
  it('целые рубли с разделителем разрядов', () => {
    expect(formatRub(8115)).toBe(n('8 115 ₽'))
    expect(formatRub(288115.4)).toBe(n('288 115 ₽'))
    expect(formatRub(187582.5)).toBe(n('187 583 ₽'))
    expect(formatRub(-157072)).toBe(n('-157 072 ₽'))
    expect(formatRub(280000)).toBe(n('280 000 ₽'))
  })
  it('ставки и тарифы', () => {
    expect(formatRubPerMin(10000)).toBe(n('10 000 ₽/мин'))
    expect(formatRubPerMin(182.4)).toBe(n('182,4 ₽/мин'))
    expect(formatTariff(35, 'км')).toBe(n('35 ₽/км'))
    expect(formatTariff(120000, 'ч')).toBe(n('120 000 ₽/ч'))
  })
})

describe('время', () => {
  it('длительность из секунд', () => {
    expect(formatDuration(2760)).toBe(n('46 мин'))
    expect(formatDuration(4320)).toBe(n('1 ч 12 мин'))
    expect(formatDuration(7200)).toBe(n('2 ч'))
    expect(formatDuration(1680)).toBe(n('28 мин'))
    expect(formatDuration(29)).toBe(n('< 1 мин'))
    expect(formatDuration(89)).toBe(n('1 мин'))
    expect(formatDuration(90)).toBe(n('2 мин'))
    expect(formatDuration(3599)).toBe(n('1 ч'))
    expect(formatDuration(100 * 3600)).toBe(n('100 ч'))
    expect(formatDuration(-600)).toBe(n('-10 мин'))
  })
  it('минуты и часы', () => {
    expect(formatMinutes(28)).toBe(n('28 мин'))
    expect(formatHours(2)).toBe(n('2 ч'))
    expect(formatHours(1.5)).toBe(n('1,5 ч'))
  })
  it('возраст сигнала', () => {
    expect(formatAge(38.7)).toBe(n('38 с'))
    expect(formatAge(125)).toBe(n('2 мин 05 с'))
    expect(formatAge(3780)).toBe(n('1 ч 03 мин'))
  })
  it('модельное время', () => {
    expect(formatModelTime(1040)).toBe('00:17:20')
    expect(formatModelTime(1040, { withSeconds: false })).toBe('00:17')
    expect(formatModelTime(0)).toBe('00:00:00')
    expect(formatModelTime(3 * 3600 + 5)).toBe('03:00:05')
  })
  it('настенное время и дата', () => {
    const d = new Date(2026, 11, 5, 2, 41, 7)
    expect(formatClock(d)).toBe('02:41')
    expect(formatClock(d, { withSeconds: true })).toBe('02:41:07')
    expect(formatDate(d)).toBe('05.12.2026')
  })
})

describe('расстояние, масса, прочее', () => {
  it('расстояние из метров, 1 знак', () => {
    expect(formatDistance(11203.9)).toBe(n('11,2 км'))
    expect(formatDistance(14100)).toBe(n('14,1 км'))
    expect(formatKm(40)).toBe(n('40 км'))
    expect(formatKm(7.5)).toBe(n('7,5 км'))
    expect(formatKm(null)).toBe(NO_DATA)
    expect(formatDistance(500)).toBe(n('0,5 км'))
    expect(formatDistance(123456)).toBe(n('123,5 км'))
    expect(formatMeters(420.4)).toBe(n('420 м'))
  })
  it('масса и количество', () => {
    expect(formatMass(6)).toBe(n('6 кг'))
    expect(formatMass(2.5)).toBe(n('2,5 кг'))
    expect(formatMass(0.25)).toBe(n('0,25 кг'))
    expect(formatMass(1200)).toBe(n('1 200 кг'))
    expect(formatUnits(2)).toBe(n('2 шт'))
  })
  it('скорость, проценты, погода', () => {
    expect(formatSpeed(60)).toBe(n('60 км/ч'))
    expect(formatPercent(0.47)).toBe(n('47 %'))
    expect(formatTemperature(-12)).toBe(n('-12 °C'))
    expect(formatWind(4)).toBe(n('4 м/с'))
    expect(formatVisibility(10000)).toBe(n('10 км'))
    expect(formatVisibility(800)).toBe(n('800 м'))
  })
  it('координаты, 5 знаков', () => {
    expect(formatCoords(60.405712, 111.764281)).toBe('60.40571, 111.76428')
    expect(formatCoords(-1.5, 2)).toBe(`${MINUS}1.50000, 2.00000`)
  })
  it('склонение', () => {
    expect(plural(1, ['рейс', 'рейса', 'рейсов'])).toBe('рейс')
    expect(plural(3, ['рейс', 'рейса', 'рейсов'])).toBe('рейса')
    expect(plural(11, ['рейс', 'рейса', 'рейсов'])).toBe('рейсов')
    expect(plural(22, ['рейс', 'рейса', 'рейсов'])).toBe('рейса')
  })
})

describe('время сценария — по смещению из строки, не по поясу браузера', () => {
  it('момент заявки', () => {
    expect(formatAt('2026-12-05T09:45:00+09:00')).toBe('09:45')
    expect(formatAt('2026-12-05T23:59:30+09:00', { withSeconds: true })).toBe('23:59:30')
    expect(formatAtDate('2026-12-05T09:45:00+09:00')).toBe('05.12.2026, 09:45')
    expect(formatAt(null)).toBe(NO_DATA)
    expect(formatAt('09:45')).toBe(NO_DATA)
    expect(formatAt('2026-13-05T09:45:00+09:00')).toBe(NO_DATA)
  })
  it('старт плана + секунды расчёта', () => {
    expect(formatClockAt('2026-12-05T09:00:00+09:00', 17 * 60 + 20)).toBe('09:17')
    expect(formatClockAt('2026-12-05T23:50:00+09:00', 20 * 60)).toBe('00:10')
    expect(formatClockAt('2026-12-05T09:00:00+09:00', null)).toBe(NO_DATA)
    expect(formatClockAt(null, 60)).toBe(NO_DATA)
  })
  it('остаток до срока', () => {
    expect(formatDeadlineDelta(45 * 60)).toBe(`осталось 45${NBSP}мин`)
    expect(formatDeadlineDelta(-12 * 60)).toBe(`Просрочена на 12${NBSP}мин`)
    expect(formatDeadlineDelta(null)).toBe(NO_DATA)
  })
})

describe('formatRubDelta', () => {
  it('знак через пробел: «+ n ₽», «− n ₽», нет данных — не ноль', () => {
    expect(formatRubDelta(160_000)).toBe(`+${NBSP}160${NBSP}000${NBSP}₽`)
    expect(formatRubDelta(-50_000)).toBe(`${MINUS}${NBSP}50${NBSP}000${NBSP}₽`)
    expect(formatRubDelta(-0.3)).toBe(`+${NBSP}0${NBSP}₽`)
    expect(formatRubDelta(null)).toBe(NO_DATA)
  })
})
