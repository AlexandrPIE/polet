import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { NO_DATA } from '@/shared/lib/format'

export interface StatProps {
  label: ReactNode
  /** Уже отформатированное значение (format.ts). `null` или «Нет данных» → «Нет данных» цветом --ink-3. */
  value: ReactNode | null | undefined
  /** Метка происхождения (ProvenanceTag) рядом со значением. */
  provenance?: ReactNode
  /** Пояснение под числом: «Дрон · 28 мин × 10 000 ₽/мин». */
  caption?: ReactNode
  size?: 'big' | 'card' | 'inline'
  className?: string
}

/** Подпись + число + происхождение (DESIGN §6). Число — tabular-nums. */
export function Stat({ label, value, provenance, caption, size = 'card', className }: StatProps) {
  const missing = value == null || value === NO_DATA
  const shown = missing ? NO_DATA : value
  if (size === 'inline') {
    return (
      <div className={cn('flex items-baseline justify-between gap-3 text-[13px] leading-[18px]', className)}>
        <dt className="text-ink-2">{label}</dt>
        <dd className={cn('flex items-center gap-1.5 text-right font-semibold', missing ? 'font-[450] text-ink-3' : 'text-ink')}>
          {shown}
          {provenance}
        </dd>
      </div>
    )
  }
  return (
    <div className={cn('grid gap-1', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="type-label">{label}</span>
        {provenance}
      </div>
      <div
        className={cn(
          size === 'big' ? 'type-big' : 'type-card-number',
          'tabular-nums',
          missing ? 'text-ink-3' : 'text-ink',
          missing && size === 'big' && 'text-[20px] leading-[34px]',
        )}
      >
        {shown}
      </div>
      {caption ? <div className="type-secondary text-ink-2">{caption}</div> : null}
    </div>
  )
}
