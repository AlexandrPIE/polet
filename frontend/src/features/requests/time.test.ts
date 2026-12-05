import { describe, expect, it } from 'vitest'
import { buildAt, isLaterAt, isValidDate, localTimeCaption, normalizeTimeInput, offsetString, sameDateAt, splitAt } from './time'

describe('splitAt — время и дата по смещению из строки', () => {
  it('берёт настенное время строки, а не часовой пояс браузера', () => {
    expect(splitAt('2026-12-07T09:40:00+09:00')).toEqual({ date: '2026-12-07', time: '09:40' })
    // Полночь по смещению сценария остаётся полночью, хотя в UTC это ещё предыдущий день.
    expect(splitAt('2026-12-08T00:15:00+09:00')).toEqual({ date: '2026-12-08', time: '00:15' })
  })
  it('мусор и пустота — null', () => {
    expect(splitAt(null)).toBeNull()
    expect(splitAt('вчера')).toBeNull()
  })
})

describe('normalizeTimeInput', () => {
  it('принимает привычные записи и дополняет нулями', () => {
    expect(normalizeTimeInput('9:05')).toBe('09:05')
    expect(normalizeTimeInput('09.40')).toBe('09:40')
    expect(normalizeTimeInput('0945')).toBe('09:45')
    expect(normalizeTimeInput('10')).toBe('10:00')
    expect(normalizeTimeInput(' 23:59 ')).toBe('23:59')
  })
  it('не время суток — null', () => {
    expect(normalizeTimeInput('')).toBeNull()
    expect(normalizeTimeInput('24:00')).toBeNull()
    expect(normalizeTimeInput('9:60')).toBeNull()
    expect(normalizeTimeInput('9:5')).toBeNull()
    expect(normalizeTimeInput('утро')).toBeNull()
  })
})

describe('isValidDate', () => {
  it('проверяет календарь', () => {
    expect(isValidDate('2026-12-07')).toBe(true)
    expect(isValidDate('2028-02-29')).toBe(true)
    expect(isValidDate('2026-02-29')).toBe(false)
    expect(isValidDate('2026-13-01')).toBe(false)
    expect(isValidDate('')).toBe(false)
  })
})

describe('buildAt — сборка строки ISO со смещением сценария', () => {
  it('дата + ЧЧ:ММ → «…T09:40:00+09:00»', () => {
    expect(buildAt('2026-12-07', '9:40', 540)).toBe('2026-12-07T09:40:00+09:00')
    expect(buildAt('2026-12-07', '23:05', 540)).toBe('2026-12-07T23:05:00+09:00')
  })
  it('разбор и сборка взаимно обратны', () => {
    const at = '2026-12-07T10:15:00+09:00'
    const p = splitAt(at)!
    expect(buildAt(p.date, p.time, 540)).toBe(at)
  })
  it('неверный ввод — null', () => {
    expect(buildAt('2026-12-07', '', 540)).toBeNull()
    expect(buildAt('', '09:00', 540)).toBeNull()
  })
  it('смещение и подпись', () => {
    expect(offsetString(540)).toBe('+09:00')
    expect(offsetString(-90)).toBe('-01:30')
    expect(localTimeCaption(540)).toBe('местное время, UTC+9')
  })
})

describe('сравнение моментов с одним смещением', () => {
  it('isLaterAt и sameDateAt', () => {
    expect(isLaterAt('2026-12-07T09:40:00+09:00', '2026-12-07T09:00:00+09:00')).toBe(true)
    expect(isLaterAt('2026-12-07T09:00:00+09:00', '2026-12-07T09:00:00+09:00')).toBe(false)
    expect(isLaterAt('2026-12-08T00:10:00+09:00', '2026-12-07T23:50:00+09:00')).toBe(true)
    expect(isLaterAt(null, '2026-12-07T09:00:00+09:00')).toBeNull()
    expect(sameDateAt('2026-12-07T09:00:00+09:00', '2026-12-07T23:00:00+09:00')).toBe(true)
    expect(sameDateAt('2026-12-07T09:00:00+09:00', '2026-12-08T09:00:00+09:00')).toBe(false)
  })
})
