import { describe, expect, it } from 'vitest'
import { checkNumber, NOT_A_NUMBER, RULES } from './rules'

describe('checkNumber', () => {
  it('вес: пусто, ноль, минус — ошибка; запятая — дробь', () => {
    expect(checkNumber('', RULES.weight)).toEqual({ value: null, error: 'Укажите вес груза' })
    expect(checkNumber('0', RULES.weight).error).toBe('Вес должен быть больше нуля')
    expect(checkNumber('-3', RULES.weight).error).toBe('Вес должен быть больше нуля')
    expect(checkNumber('2,5', RULES.weight)).toEqual({ value: 2.5, error: null })
    expect(checkNumber('abc', RULES.weight)).toEqual({ value: null, error: NOT_A_NUMBER })
  })

  it('количество — целое от 1', () => {
    expect(checkNumber('1,5', RULES.units).error).toBe('Количество — целое число от 1')
    expect(checkNumber('0', RULES.units).error).toBe('Количество — целое число от 1')
    expect(checkNumber('7', RULES.units)).toEqual({ value: 7, error: null })
  })

  it('готовность: ноль допустим, минус — нет', () => {
    expect(checkNumber('0', RULES.readyAfter)).toEqual({ value: 0, error: null })
    expect(checkNumber('-3', RULES.readyAfter).error).toBe('Время готовности не может быть отрицательным')
  })

  it('ставка простоя: пусто — неизвестна (null) без ошибки; 5 000 с пробелом', () => {
    expect(checkNumber('', RULES.downtimeRate)).toEqual({ value: null, error: null })
    expect(checkNumber('5 000', RULES.downtimeRate)).toEqual({ value: 5000, error: null })
    expect(checkNumber('-1', RULES.downtimeRate).error).toBe('Ставка не может быть отрицательной')
  })

  it('тариф: пусто — тарифа нет (null) без ошибки', () => {
    expect(checkNumber('', RULES.tariff)).toEqual({ value: null, error: null })
  })

  it('срок больше нуля', () => {
    expect(checkNumber('0', RULES.deadline).error).toBe('Срок должен быть больше нуля')
    expect(checkNumber('4', RULES.deadline)).toEqual({ value: 4, error: null })
  })
})
