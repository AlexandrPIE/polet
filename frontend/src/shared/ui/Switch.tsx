import { Switch as RSwitch } from 'radix-ui'
import { useId, type ReactNode, type Ref } from 'react'
import { cn } from '@/shared/lib/cn'

export interface SwitchProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  /** Видимая подпись. Без неё — обязательно `aria-label`. */
  label?: ReactNode
  /** Подсказка под подписью: «Забрать груз с площадки». */
  description?: ReactNode
  disabled?: boolean
  invalid?: boolean
  name?: string
  'aria-label'?: string
  ref?: Ref<HTMLButtonElement>
  className?: string
}

/** Переключатель (DESIGN §6): включён — синий, выключен — --gray-300. Подпись слева, переключатель справа. */
export function Switch({ checked, onCheckedChange, label, description, disabled, invalid, name, ref, className, ...aria }: SwitchProps) {
  const id = useId()
  const control = (
    <RSwitch.Root
      ref={ref}
      id={id}
      name={name}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={aria['aria-label']}
      aria-invalid={invalid || undefined}
      aria-describedby={description ? `${id}-d` : undefined}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-pill p-0.5 focus-ring',
        'bg-gray-300 transition-colors duration-(--dur-fast) ease-glass',
        'hover:bg-(--ink-4) data-[state=checked]:bg-blue-deep data-[state=checked]:hover:bg-blue-deep-hover',
        'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-gray-300 disabled:data-[state=checked]:hover:bg-blue-deep',
        invalid && 'ring-2 ring-fail',
      )}
    >
      <RSwitch.Thumb
        className={cn(
          'block size-[18px] rounded-pill bg-white shadow-lift transition-transform duration-(--dur-fast) ease-glass',
          'data-[state=checked]:translate-x-4',
        )}
      />
    </RSwitch.Root>
  )
  if (!label) return control
  return (
    <div className={cn('flex items-center', className)}>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className={cn('block cursor-pointer py-1 pr-3 type-section text-ink', disabled && 'cursor-not-allowed text-ink-3')}>
          {label}
        </label>
        {description ? (
          <p id={`${id}-d`} className="type-hint">
            {description}
          </p>
        ) : null}
      </div>
      {control}
    </div>
  )
}
