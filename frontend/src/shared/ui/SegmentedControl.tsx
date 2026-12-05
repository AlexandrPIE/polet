import { RadioGroup } from 'radix-ui'
import type { ReactNode, Ref } from 'react'
import { cn } from '@/shared/lib/cn'

export interface SegmentOption<V extends string = string> {
  value: V
  label: ReactNode
  /** Полное имя, если `label` сокращён («Неизв.» → «Неизвестно»). */
  ariaLabel?: string
  disabled?: boolean
}

export interface SegmentedControlProps<V extends string = string> {
  options: readonly SegmentOption<V>[]
  /** `null` — ничего не выбрано. */
  value: V | null
  onValueChange: (value: V) => void
  'aria-label'?: string
  'aria-labelledby'?: string
  disabled?: boolean
  invalid?: boolean
  name?: string
  ref?: Ref<HTMLDivElement>
  className?: string
}

/**
 * Сегменты (DESIGN §6): дорожка rgba(13,20,33,.06), выбранный сегмент — белый с тенью.
 * Семантика — радиогруппа Radix: Tab попадает в выбранный сегмент, стрелки переключают.
 */
export function SegmentedControl<V extends string = string>({
  options,
  value,
  onValueChange,
  disabled,
  invalid,
  name,
  ref,
  className,
  ...aria
}: SegmentedControlProps<V>) {
  return (
    <RadioGroup.Root
      ref={ref}
      value={value ?? ''}
      onValueChange={(v) => onValueChange(v as V)}
      orientation="horizontal"
      loop
      disabled={disabled}
      name={name}
      aria-label={aria['aria-label']}
      aria-labelledby={aria['aria-labelledby']}
      aria-invalid={invalid || undefined}
      className={cn(
        'grid h-9 auto-cols-fr grid-flow-col gap-0.5 rounded-[9px] bg-track p-0.5',
        invalid && 'shadow-[inset_0_0_0_1px_var(--fail)]',
        disabled && 'opacity-60',
        className,
      )}
    >
      {options.map((o) => (
        <RadioGroup.Item
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          aria-label={o.ariaLabel}
          className={cn(
            'min-w-0 truncate rounded-[7px] px-1 text-center text-[12px] leading-4 font-[550] text-ink-2 focus-ring',
            'transition-[background,box-shadow,color] duration-(--dur-fast) ease-glass',
            'hover:bg-(--field) hover:text-ink',
            'data-[state=checked]:bg-white data-[state=checked]:font-semibold data-[state=checked]:text-ink data-[state=checked]:shadow-lift',
            'data-[disabled]:cursor-not-allowed data-[disabled]:text-ink-4 data-[disabled]:hover:bg-transparent',
          )}
        >
          {o.label}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  )
}
