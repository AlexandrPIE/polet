/**
 * Правила числовых полей: разбор текста поля и сообщение об ошибке по-русски (DESIGN §7).
 * Это проверка ввода, а не расчёт: ограничения повторяют контракт API (`CalcInputs`, `Weather`, `Tariffs`).
 */
import { parseDecimalInput } from '@/shared/lib/number-input'

export interface NumberRule {
  /** Сообщение для пустого поля. Нет — пустое поле допустимо и означает `null`. */
  required?: string
  /** Только целые. */
  integer?: string
  min?: { value: number; inclusive: boolean; message: string }
  max?: { value: number; message: string }
}

export interface NumberCheck {
  value: number | null
  error: string | null
}

export const NOT_A_NUMBER = 'Введите число'

export function checkNumber(text: string, rule: NumberRule): NumberCheck {
  const parsed = parseDecimalInput(text)
  if (parsed === null) return { value: null, error: rule.required ?? null }
  if (Number.isNaN(parsed) || !Number.isFinite(parsed)) return { value: null, error: rule.integer ?? NOT_A_NUMBER }
  if (rule.integer && !Number.isInteger(parsed)) return { value: null, error: rule.integer }
  if (rule.min) {
    const ok = rule.min.inclusive ? parsed >= rule.min.value : parsed > rule.min.value
    if (!ok) return { value: null, error: rule.min.message }
  }
  if (rule.max && parsed > rule.max.value) return { value: null, error: rule.max.message }
  return { value: parsed, error: null }
}

// ── Правила полей расчёта ────────────────────────────────────────────────

export const RULES = {
  weight: {
    required: 'Укажите вес груза',
    min: { value: 0, inclusive: false, message: 'Вес должен быть больше нуля' },
    max: { value: 100_000, message: 'Вес — не больше 100 000 кг' },
  },
  units: {
    required: 'Укажите количество',
    integer: 'Количество — целое число от 1',
    min: { value: 1, inclusive: true, message: 'Количество — целое число от 1' },
    max: { value: 10_000, message: 'Количество — не больше 10 000' },
  },
  readyAfter: {
    required: 'Укажите, через сколько минут груз готов (0 — уже готов)',
    min: { value: 0, inclusive: true, message: 'Время готовности не может быть отрицательным' },
    max: { value: 10_080, message: 'Время готовности — не больше 10 080 мин (7 суток)' },
  },
  deadline: {
    required: 'Укажите срок',
    min: { value: 0, inclusive: false, message: 'Срок должен быть больше нуля' },
    max: { value: 720, message: 'Срок — не больше 720 ч' },
  },
  /** Пустая ставка — «ставка неизвестна» (`null`), не ошибка. */
  downtimeRate: {
    min: { value: 0, inclusive: true, message: 'Ставка не может быть отрицательной' },
    max: { value: 100_000_000, message: 'Ставка — не больше 100 000 000 ₽/мин' },
  },
  temperature: { required: 'Укажите температуру' },
  wind: {
    required: 'Укажите скорость ветра',
    min: { value: 0, inclusive: true, message: 'Ветер не может быть отрицательным' },
  },
  visibility: {
    required: 'Укажите видимость',
    min: { value: 0, inclusive: true, message: 'Видимость не может быть отрицательной' },
  },
  factor: {
    required: 'Укажите коэффициент',
    min: { value: 0, inclusive: false, message: 'Коэффициент должен быть больше нуля' },
  },
  speed: {
    required: 'Укажите скорость',
    min: { value: 0, inclusive: false, message: 'Скорость должна быть больше нуля' },
    max: { value: 1_000, message: 'Скорость — не больше 1 000 км/ч' },
  },
  /** Пустой тариф — «тариф отсутствует» (`null`): стоимость будет «Нет данных». */
  tariff: {
    min: { value: 0, inclusive: true, message: 'Тариф не может быть отрицательным' },
  },
} satisfies Record<string, NumberRule>
