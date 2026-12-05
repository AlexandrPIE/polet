import type { ComponentPropsWithRef, ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { fieldBoxClass, fieldInputClass, useFieldControl } from './Field'

export interface TextFieldProps extends Omit<ComponentPropsWithRef<'input'>, 'size'> {
  /** Значок или текст слева внутри поля. */
  leading?: ReactNode
  /** Текст справа внутри поля (единица). */
  trailing?: ReactNode
  /** Состояние ошибки без Field (обычно берётся из Field). */
  invalid?: boolean
  boxClassName?: string
}

/**
 * Текстовое поле. Внутри `Field` получает id и aria-связки автоматически.
 * Совместимо с react-hook-form: `<TextField {...register('forward.name')} />` (ref — обычный проп в React 19).
 */
export function TextField({ leading, trailing, invalid, disabled, className, boxClassName, ...rest }: TextFieldProps) {
  const field = useFieldControl()
  const isInvalid = invalid ?? field?.invalid ?? false
  const isDisabled = disabled ?? field?.disabled ?? false
  return (
    <div
      className={cn(fieldBoxClass, boxClassName)}
      data-invalid={isInvalid || undefined}
      data-disabled={isDisabled || undefined}
    >
      {leading ? <span className="flex shrink-0 text-ink-4">{leading}</span> : null}
      <input
        autoComplete="off"
        {...field?.control}
        aria-invalid={isInvalid || undefined}
        {...rest}
        disabled={isDisabled}
        className={cn(fieldInputClass, className)}
      />
      {trailing ? <span className="shrink-0 text-[13px] leading-[18px] text-ink-4">{trailing}</span> : null}
    </div>
  )
}
