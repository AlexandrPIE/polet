import { useId, type ComponentPropsWithRef } from 'react'
import { cn } from '@/shared/lib/cn'
import { fieldBoxClass, fieldInputClass, useFieldControl } from './Field'

export interface NumberFieldProps extends Omit<ComponentPropsWithRef<'input'>, 'type' | 'size'> {
  /** Единица справа внутри поля: «кг», «шт», «₽ за минуту простоя». */
  unit?: string
  invalid?: boolean
  boxClassName?: string
}

/**
 * Числовое поле (DESIGN §6): единица справа, `inputmode="decimal"`, принимает запятую и точку.
 * Это обычный текстовый input — значение строкой; разбор — `parseDecimalInput` (shared/lib/number-input.ts)
 * в схеме формы. Пустое поле — это «нет значения», а не ноль.
 */
export function NumberField({ unit, invalid, disabled, className, boxClassName, ...rest }: NumberFieldProps) {
  const field = useFieldControl()
  const isInvalid = invalid ?? field?.invalid ?? false
  const isDisabled = disabled ?? field?.disabled ?? false
  const unitId = useId()
  // Единица читается диктором вместе с полем: «Общий вес, кг».
  const describedBy = [rest['aria-describedby'] ?? field?.control['aria-describedby'], unit ? unitId : null]
    .filter(Boolean)
    .join(' ') || undefined
  return (
    <div
      className={cn(fieldBoxClass, boxClassName)}
      data-invalid={isInvalid || undefined}
      data-disabled={isDisabled || undefined}
    >
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        {...field?.control}
        aria-invalid={isInvalid || undefined}
        {...rest}
        aria-describedby={describedBy}
        disabled={isDisabled}
        className={cn(fieldInputClass, 'tabular-nums', className)}
      />
      {unit ? (
        <span id={unitId} className="shrink-0 text-[13px] leading-[18px] text-ink-4">
          {unit}
        </span>
      ) : null}
    </div>
  )
}
