import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { StatusFailIcon, StatusNoDataIcon, StatusOkIcon, StatusRiskIcon } from './icons'
import { Tooltip } from './Tooltip'

/** Статус проверки модели — `VehicleResult.status` из контракта. */
export type CheckStatus = 'pass' | 'fail' | 'insufficient_data'

export const STATUS_TEXT: Record<CheckStatus, { full: string; short: string }> = {
  pass: { full: 'Проходит проверку модели', short: 'Проходит' },
  fail: { full: 'Не проходит проверку модели', short: 'Не проходит' },
  insufficient_data: { full: 'Недостаточно данных', short: 'Мало данных' },
}

export type ChipTone = 'ok' | 'fail' | 'nodata' | 'risk'

const toneClass: Record<ChipTone, string> = {
  ok: 'text-ok bg-ok-bg',
  fail: 'text-fail bg-fail-bg',
  nodata: 'text-nodata bg-nodata-bg',
  risk: 'text-risk bg-risk-bg',
}

const toneIcon: Record<ChipTone, (p: { size?: number }) => ReactNode> = {
  ok: StatusOkIcon,
  fail: StatusFailIcon,
  nodata: StatusNoDataIcon,
  risk: StatusRiskIcon,
}

/** Метка-статус: всегда значок + текст (статус не только цветом, DESIGN §1 п. 6). */
export function Chip({ tone, children, icon = true, className }: { tone: ChipTone; children: ReactNode; icon?: boolean; className?: string }) {
  const Icon = toneIcon[tone]
  return (
    <span
      className={cn(
        'inline-flex h-fit w-fit items-center gap-[5px] rounded-pill py-[3px] pr-2 pl-1.5 text-[12px] leading-4 font-semibold whitespace-nowrap',
        !icon && 'pl-2',
        toneClass[tone],
        className,
      )}
    >
      {icon ? <Icon size={13} /> : null}
      {children}
    </span>
  )
}

const statusTone: Record<CheckStatus, ChipTone> = { pass: 'ok', fail: 'fail', insufficient_data: 'nodata' }

export interface StatusChipProps {
  status: CheckStatus
  /** Короткая форма для карточки транспорта; полный текст — в подсказке и aria-label. */
  short?: boolean
  /** Короткую метку можно сфокусировать ради подсказки; внутри другого фокусируемого элемента — `false`. */
  focusable?: boolean
  className?: string
}

export function StatusChip({ status, short = false, focusable = true, className }: StatusChipProps) {
  const text = STATUS_TEXT[status]
  if (!short) {
    return (
      <Chip tone={statusTone[status]} className={className}>
        {text.full}
      </Chip>
    )
  }
  return (
    <Tooltip content={text.full}>
      <span role="img" aria-label={text.full} tabIndex={focusable ? 0 : undefined} className="inline-flex h-fit w-fit items-center rounded-pill focus-ring">
        <Chip tone={statusTone[status]} className={className}>
          <span aria-hidden>{text.short}</span>
        </Chip>
      </span>
    </Tooltip>
  )
}
