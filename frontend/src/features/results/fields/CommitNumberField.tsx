/**
 * Числовое поле, которое само хранит текст ввода и отдаёт наружу только проверенное число.
 *
 * - Текст поля живёт локально: «1,» или «−» можно набирать, не ломая данных.
 * - Верное значение сразу уходит в `onCommit` (черновик расчёта); неверное — `null` (`invalidCommit="null"`,
 *   поле в черновике очищается) или не уходит вовсе (`"keep"`, остаётся последнее верное).
 * - Внешнее изменение значения (загружен расчёт, сброс) переписывает текст.
 * - Поле регистрирует свою ошибку в реестре (features/workspace/fieldErrors.ts): пока ошибка есть,
 *   предварительный расчёт не идёт, «Рассчитать» не отправляет запрос и переводит фокус сюда.
 * - Ошибка видна после ухода из поля, после попытки расчёта или сразу, если введено что-то неверное.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useErrorsRevealed, useRegisterField } from '@/features/workspace/fieldErrors'
import { formatNumber } from '@/shared/lib/format'
import { Field, NumberField } from '@/shared/ui'
import { checkNumber, type NumberRule } from './rules'

export interface CommitNumberFieldProps {
  /** Путь поля для реестра ошибок: `forward.weight_kg`. Уникален на экране. */
  fieldKey: string
  label: ReactNode
  value: number | null | undefined
  onCommit: (value: number | null) => void
  rule: NumberRule
  unit?: string
  hint?: ReactNode
  labelAside?: ReactNode
  /** Что делать с неверным вводом: очистить значение в черновике (`null`) или оставить последнее верное. */
  invalidCommit?: 'null' | 'keep'
  placeholder?: string
  disabled?: boolean
  className?: string
  boxClassName?: string
}

/** Число → текст поля: «6», «0,5», «10 000». */
export function numberToFieldText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? formatNumber(value, { maxFraction: 6 }) : ''
}

export function CommitNumberField({
  fieldKey,
  label,
  value,
  onCommit,
  rule,
  unit,
  hint,
  labelAside,
  invalidCommit = 'null',
  placeholder,
  disabled,
  className,
  boxClassName,
}: CommitNumberFieldProps) {
  const [text, setText] = useState(() => numberToFieldText(value))
  const [touched, setTouched] = useState(false)
  const committed = useRef<number | null>(value ?? null)
  const input = useRef<HTMLInputElement | null>(null)
  const revealed = useErrorsRevealed()

  useEffect(() => {
    const v = value ?? null
    if (v !== committed.current) {
      committed.current = v
      setText(numberToFieldText(v))
    }
  }, [value])

  const { error } = disabled ? { error: null } : checkNumber(text, rule)
  useRegisterField(fieldKey, error, () => input.current)
  const shown = error !== null && (touched || revealed || text.trim() !== '') ? error : null

  function change(next: string) {
    setText(next)
    const r = checkNumber(next, rule)
    if (r.error === null) {
      committed.current = r.value
      onCommit(r.value)
    } else if (invalidCommit === 'null' && committed.current !== null) {
      committed.current = null
      onCommit(null)
    }
  }

  return (
    <Field label={label} hint={hint} error={shown} labelAside={labelAside} required={Boolean(rule.required)} className={className}>
      <NumberField
        ref={input}
        unit={unit}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        boxClassName={boxClassName}
        onChange={(e) => change(e.target.value)}
        onBlur={() => setTouched(true)}
      />
    </Field>
  )
}
