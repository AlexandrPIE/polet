import { CircleExclamationPoint, CircleCheck, Info, TriangleExclamationPoint } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

export type BannerTone = 'info' | 'ok' | 'risk' | 'fail'

const TONE: Record<BannerTone, { box: string; Icon: typeof Info }> = {
  info: { box: 'border-field-line bg-glass-strong text-ink', Icon: Info },
  ok: { box: 'border-field-line bg-glass-strong text-ink [&_[data-icon]]:text-ok', Icon: CircleCheck },
  risk: { box: 'border-risk-line bg-glass-strong text-ink [&_[data-icon]]:text-risk', Icon: TriangleExclamationPoint },
  fail: { box: 'border-alert-line bg-alert-bg text-alert-ink', Icon: CircleExclamationPoint },
}

export interface BannerProps {
  tone?: BannerTone
  title?: ReactNode
  children?: ReactNode
  /** Действие справа: «Повторить». */
  action?: ReactNode
  /** Плавает над картой: размытие и тень (плашки «Нет связи с сервером», «Связь потеряна»). */
  floating?: boolean
  /** `alert` — срочное (потеря связи); `status` — вежливое объявление. */
  role?: 'alert' | 'status'
  className?: string
}

/** Плашка-сообщение. Значок + текст, не только цвет. */
export function Banner({ tone = 'info', title, children, action, floating, role, className }: BannerProps) {
  const t = TONE[tone]
  return (
    <div
      role={role}
      className={cn(
        'flex items-center gap-2.5 rounded-card border px-3.5 py-2.5 text-[13px] leading-[18px]',
        t.box,
        floating && 'shadow-glass backdrop-blur-[18px]',
        className,
      )}
    >
      <t.Icon data-icon aria-hidden className="size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {title ? <b className="font-[650]">{title}</b> : null}
        {title && children ? ' ' : null}
        {children}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  )
}
