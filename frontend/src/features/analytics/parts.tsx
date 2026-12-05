/**
 * Общие элементы раздела «Аналитика полётов»: светлый лист отчёта (DESIGN §5.5), статус рейса словом и знаком,
 * метка симуляции, плитка показателя.
 */
import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import type { FlightOutcome } from './api'
import { OUTCOME_GLYPH, OUTCOME_TEXT } from './display'

const OUTCOME_CLASS: Record<FlightOutcome, string> = {
  success: 'bg-report-ok-bg text-report-ok',
  late: 'bg-report-late-bg text-report-late',
  failed: 'bg-report-fail-bg text-report-fail',
  in_flight: 'bg-report-flight-bg text-report-flight',
}

/** Статус рейса: знак + слово; цвет только дублирует их. */
export function OutcomeBadge({ outcome, className }: { outcome: FlightOutcome; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 px-2 py-0.5 text-[12.5px] leading-[18px] font-semibold whitespace-nowrap',
        OUTCOME_CLASS[outcome],
        className,
      )}
    >
      <span aria-hidden className="w-3 text-center">
        {OUTCOME_GLYPH[outcome]}
      </span>
      {OUTCOME_TEXT[outcome]}
    </span>
  )
}

/** Метка «симуляция» на светлом листе. */
export function SimBadge({ children = 'симуляция', title }: { children?: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center border border-report-sim-line bg-report-sim-bg px-1.5 text-[11px] leading-4 font-semibold tracking-[0.02em] text-report-sim uppercase"
    >
      {children}
    </span>
  )
}

/** Плитка сводного показателя: подпись, значение, пояснение. */
export function KpiTile({
  label,
  value,
  unit,
  detail,
  hint,
  muted,
}: {
  label: string
  value: string
  unit?: string
  detail?: ReactNode
  hint?: ReactNode
  /** Значение — «Нет данных»: мельче и серым. */
  muted?: boolean
}) {
  return (
    <div className="report-paper flex min-w-0 flex-col gap-1 border border-report-line bg-report-card px-4 py-3">
      <dt className="text-[12.5px] leading-[17px] font-semibold text-report-ink-2">{label}</dt>
      <dd className="flex min-w-0 flex-col gap-1">
        <span
          className={cn(
            'leading-tight tabular-nums',
            muted ? 'text-[17px] font-semibold text-report-ink-3' : 'text-[28px] font-semibold text-report-ink',
          )}
        >
          {value}
          {unit && !muted ? <span className="ml-1 text-[15px] font-medium text-report-ink-2">{unit}</span> : null}
        </span>
        {detail ? <span className="text-[12.5px] leading-[17px] text-report-ink-2">{detail}</span> : null}
        {hint ? <span className="text-[11.5px] leading-4 text-report-ink-3">{hint}</span> : null}
      </dd>
    </div>
  )
}

export function SectionHeading({ id, title, aside }: { id?: string; title: string; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 id={id} className="text-[16px] leading-6 font-semibold text-report-ink">
        {title}
      </h2>
      {aside ? <div className="text-[12.5px] leading-[17px] text-report-ink-3">{aside}</div> : null}
    </div>
  )
}
