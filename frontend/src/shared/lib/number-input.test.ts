import { describe, expect, it } from 'vitest'
import { parseDecimalInput } from './number-input'

describe('parseDecimalInput', () => {
  it('запятая и точка', () => {
    expect(parseDecimalInput('1,5')).toBe(1.5)
    expect(parseDecimalInput('1.5')).toBe(1.5)
    expect(parseDecimalInput('10 000')).toBe(10000)
    expect(parseDecimalInput('−12')).toBe(-12)
  })
  it('пусто — null, мусор — NaN', () => {
    expect(parseDecimalInput('')).toBeNull()
    expect(parseDecimalInput('  ')).toBeNull()
    expect(parseDecimalInput('abc')).toBeNaN()
    expect(parseDecimalInput('1,2,3')).toBeNaN()
  })
})
