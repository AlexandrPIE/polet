import { describe, expect, it } from 'vitest'
import { compare } from './compare'

describe('compare (разность из API)', () => {
  it('слово по знаку разности, модуль для показа', () => {
    expect(compare('duration', 200)).toEqual({ word: 'дольше', amount: 200 })
    expect(compare('duration', -200)).toEqual({ word: 'быстрее', amount: 200 })
    expect(compare('money', 1000)).toEqual({ word: 'дороже', amount: 1000 })
    expect(compare('money', -1000)).toEqual({ word: 'дешевле', amount: 1000 })
    expect(compare('moment', -50)).toEqual({ word: 'раньше', amount: 50 })
  })

  it('ноль — «без изменений» без числа', () => {
    expect(compare('money', 0)).toEqual({ word: 'без изменений', amount: null })
  })

  it('одинаковые на экране значения — «без изменений»', () => {
    expect(compare('money', 0.1, true)).toEqual({ word: 'без изменений', amount: null })
  })

  it('null — «Нет данных» (не ноль)', () => {
    expect(compare('money', null)).toEqual({ word: null, amount: null })
    expect(compare('money', undefined)).toEqual({ word: null, amount: null })
  })
})
