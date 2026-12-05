import { useId, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { SegmentedControl, type SegmentOption } from './SegmentedControl'

/** Трёхпозиционный признак — `Tri` из контракта API. */
export type Tri = 'yes' | 'no' | 'unknown'

const OPTIONS: readonly SegmentOption<Tri>[] = [
  { value: 'yes', label: 'Да' },
  { value: 'no', label: 'Нет' },
  { value: 'unknown', label: 'Неизв.', ariaLabel: 'Неизвестно' },
]

export interface TriStateProps {
  label: ReactNode
  value: Tri | null
  onValueChange: (value: Tri) => void
  disabled?: boolean
  /** Метка справа от подписи (происхождение значения). */
  aside?: ReactNode
  className?: string
}

/** Да · Нет · Неизвестно — строкой: подпись слева, сегменты 170 px справа (как в макете). */
export function TriState({ label, value, onValueChange, disabled, aside, className }: TriStateProps) {
  const id = useId()
  return (
    <div className={cn('flex items-center justify-between gap-2 text-[13px] leading-[18px]', className)}>
      <span id={id} className="flex min-w-0 items-center gap-1.5 text-ink">
        {label}
        {aside}
      </span>
      <SegmentedControl
        aria-labelledby={id}
        options={OPTIONS}
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        className="w-[170px] shrink-0"
      />
    </div>
  )
}
