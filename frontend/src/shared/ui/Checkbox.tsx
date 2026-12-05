import { Check, Minus } from 'lucide-react'
import { Checkbox as RCheckbox } from 'radix-ui'
import { useId, type ReactNode, type Ref } from 'react'
import { cn } from '@/shared/lib/cn'

export interface CheckboxProps {
  checked: boolean | 'indeterminate'
  onCheckedChange: (checked: boolean) => void
  label: ReactNode
  description?: ReactNode
  disabled?: boolean
  invalid?: boolean
  name?: string
  ref?: Ref<HTMLButtonElement>
  className?: string
}

/** Флажок с подписью: «Можно разделить на несколько рейсов». */
export function Checkbox({ checked, onCheckedChange, label, description, disabled, invalid, name, ref, className }: CheckboxProps) {
  const id = useId()
  return (
    <div className={cn('flex min-h-9 items-center', className)}>
        <RCheckbox.Root
          ref={ref}
          id={id}
          name={name}
          checked={checked}
          onCheckedChange={(v) => onCheckedChange(v === true)}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={description ? `${id}-d` : undefined}
          className={cn(
            'grid size-4 shrink-0 place-items-center border border-(--ink-4) bg-field focus-ring',
            'transition-colors duration-(--dur-fast) ease-glass hover:border-blue',
            'data-[state=checked]:border-blue data-[state=checked]:bg-blue-deep data-[state=indeterminate]:border-blue data-[state=indeterminate]:bg-blue-deep',
            'data-[state=checked]:hover:bg-blue-deep-hover',
            'disabled:cursor-not-allowed disabled:border-gray-300 disabled:bg-track disabled:data-[state=checked]:bg-gray-300',
            invalid && 'border-fail',
          )}
        >
          <RCheckbox.Indicator className="text-white">
            {checked === 'indeterminate' ? (
              <Minus aria-hidden className="size-3" strokeWidth={3} />
            ) : (
              <Check aria-hidden className="size-3" strokeWidth={3} />
            )}
          </RCheckbox.Indicator>
        </RCheckbox.Root>
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className={cn('block cursor-pointer py-1 pl-2 text-[13px] leading-[18px] text-ink-2', disabled && 'cursor-not-allowed text-ink-3')}>
          {label}
        </label>
        {description ? (
          <p id={`${id}-d`} className="pl-2 type-hint">
            {description}
          </p>
        ) : null}
      </div>
    </div>
  )
}
