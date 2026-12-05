import { CircleExclamationPoint } from 'lucide-react'
import { createContext, useContext, useId, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

/**
 * Поле формы: подпись, подсказка, ошибка и связка `aria-describedby` (DESIGN §6, §7).
 *
 *   <Field label="Общий вес" hint="…" error={errors.weight?.message}>
 *     <NumberField unit="кг" {...register('forward.weight_kg')} />
 *   </Field>
 *
 * Элемент управления внутри (TextField, NumberField, Select) сам берёт из контекста
 * `id`, `aria-describedby`, `aria-invalid`.
 */
export interface FieldControlProps {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
  'aria-required'?: true
}

interface FieldContextValue {
  control: FieldControlProps
  invalid: boolean
  disabled: boolean
  labelId: string
}

const FieldContext = createContext<FieldContextValue | null>(null)

export function useFieldControl(): FieldContextValue | null {
  return useContext(FieldContext)
}

export interface FieldProps {
  label: ReactNode
  /** Подсказка или следствие ввода: «3 кг на единицу · 1 рейс при грузоподъёмности 30 кг». */
  hint?: ReactNode
  /** Текст ошибки. Есть ошибка — красный контур, значок и текст под полем. */
  error?: ReactNode
  /** Метка рядом с подписью (например, ProvenanceTag «ввод»). */
  labelAside?: ReactNode
  required?: boolean
  disabled?: boolean
  className?: string
  children: ReactNode
  /** Свой id элемента управления (по умолчанию — сгенерированный). */
  id?: string
}

export function Field({ label, hint, error, labelAside, required, disabled = false, className, children, id }: FieldProps) {
  const auto = useId()
  const controlId = id ?? `f${auto}`
  const hintId = `${controlId}-hint`
  const errorId = `${controlId}-error`
  const labelId = `${controlId}-label`
  const invalid = error != null && error !== false && error !== ''
  const describedBy = [invalid ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  return (
    <FieldContext.Provider
      value={{
        control: {
          id: controlId,
          'aria-describedby': describedBy,
          'aria-invalid': invalid ? true : undefined,
          'aria-required': required ? true : undefined,
        },
        invalid,
        disabled,
        labelId,
      }}
    >
      <div className={cn('grid min-w-0 gap-1', className)} data-invalid={invalid || undefined}>
        <div className="flex min-h-4 items-center justify-between gap-2">
          <label id={labelId} htmlFor={controlId} className={cn('type-label', disabled && 'opacity-70')}>
            {label}
          </label>
          {labelAside}
        </div>
        {children}
        {invalid ? (
          <p id={errorId} className="flex items-start gap-1 text-[12px] leading-4 font-[550] text-fail">
            <CircleExclamationPoint aria-hidden className="mt-px size-3.5 shrink-0" />
            <span>{error}</span>
          </p>
        ) : null}
        {hint ? (
          <p id={hintId} className="type-hint">
            {hint}
          </p>
        ) : null}
      </div>
    </FieldContext.Provider>
  )
}

/** Общие классы «коробки» поля: --field, контур --field-line, радиус 10, высота 40 (DESIGN §6). */
export const fieldBoxClass =
  'flex h-10 w-full min-w-0 items-center gap-2 rounded-field border border-field-line bg-field px-[11px] ' +
  'text-[15px] leading-[22px] text-ink transition-[border-color,box-shadow,background] duration-(--dur-fast) ease-glass ' +
  'hover:border-(--glass-line) hover:bg-field-strong ' +
  'focus-within:border-blue focus-within:shadow-[0_0_0_3px_var(--blue-ring)] focus-within:hover:border-blue ' +
  'data-[invalid]:border-fail data-[invalid]:focus-within:border-fail data-[invalid]:focus-within:shadow-[0_0_0_3px_var(--fail-bg)] ' +
  'data-[disabled]:cursor-not-allowed data-[disabled]:bg-track data-[disabled]:text-ink-3 data-[disabled]:hover:border-field-line'

export const fieldInputClass =
  'h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-4 disabled:cursor-not-allowed focus-visible:shadow-none'
