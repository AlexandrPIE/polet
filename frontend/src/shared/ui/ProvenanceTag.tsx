import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { formatDate } from '@/shared/lib/format'
import { Tooltip } from './Tooltip'

/** Происхождение значения — `Provenance.kind` из контракта (CLAUDE.md). */
export type ProvenanceKind = 'verified' | 'synthetic' | 'user_input' | 'unknown'

const KIND: Record<ProvenanceKind, { text: string; title: string; className: string }> = {
  verified: { text: 'источник', title: 'Подтверждённые данные', className: 'border-solid border-ok text-ok' },
  synthetic: { text: 'модель', title: 'Модельное значение', className: 'border-dashed border-ink-3 text-ink-3' },
  user_input: { text: 'ввод', title: 'Введено пользователем', className: 'border-solid border-blue text-blue' },
  unknown: { text: 'нет данных', title: 'Данных нет', className: 'border-dashed border-ink-4 text-ink-3' },
}

export interface ProvenanceTagProps {
  kind: ProvenanceKind
  /** Для `verified` — название источника: «OSM». */
  source?: string
  /** Дата актуальности (ISO). */
  asOf?: string | null
  /** Пояснение. */
  note?: ReactNode
  className?: string
}

/**
 * Метка происхождения рядом со значением (DESIGN §6): «OSM», «модель», «ввод», «нет данных».
 * Если есть источник, дата или пояснение — метка фокусируемая и раскрывает их в подсказке.
 */
export function ProvenanceTag({ kind, source, asOf, note, className }: ProvenanceTagProps) {
  const k = KIND[kind]
  const text = kind === 'verified' && source ? source : k.text
  const details = [source && kind !== 'verified' ? `Источник: ${source}` : null, asOf ? `Дата: ${formatDate(asOf)}` : null]
    .filter(Boolean)
    .join(' · ')
  const hasTooltip = Boolean(details || note || kind !== 'verified')
  const tag = (
    <span
      tabIndex={hasTooltip ? 0 : undefined}
      aria-label={`${k.title}${kind === 'verified' && source ? `: ${source}` : ''}`}
      className={cn(
        'inline-flex h-fit w-fit shrink-0 items-center rounded-[5px] border px-1.5 text-[11px] leading-[15px] font-[550] whitespace-nowrap focus-ring',
        k.className,
        className,
      )}
    >
      <span aria-hidden>{text}</span>
    </span>
  )
  if (!hasTooltip) return tag
  return (
    <Tooltip
      content={
        <span className="grid gap-0.5">
          <span className="font-semibold">{k.title}</span>
          {details ? <span className="text-ink-2">{details}</span> : null}
          {note ? <span className="text-ink-2">{note}</span> : null}
        </span>
      }
    >
      {tag}
    </Tooltip>
  )
}

/** Метка «симуляция» (янтарная, DESIGN §4.2): HUD, журнал. */
export function SimulationTag({ children = 'симуляция', className }: { children?: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-fit w-fit shrink-0 items-center rounded-[5px] border border-risk-line bg-risk-bg px-1.5 text-[11px] leading-[15px] font-[550] whitespace-nowrap text-risk',
        className,
      )}
    >
      {children}
    </span>
  )
}
