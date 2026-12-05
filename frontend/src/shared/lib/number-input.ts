/**
 * Разбор числа из поля ввода: принимает запятую и точку, пробелы-разделители разрядов.
 * Пустая строка → null (не ноль!). Не число → NaN (ошибку показывает валидация формы).
 */
export function parseDecimalInput(raw: string): number | null {
  const s = raw.replace(/[\s  ]/g, '').replace(',', '.').replace('−', '-')
  if (s === '') return null
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return Number.NaN
  return Number(s)
}
