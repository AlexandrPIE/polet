/**
 * Время часов сценария (DESIGN §2, §6; ARCHITECTURE §15.2): моноширинное, по смещению из строки.
 * Часы стоят — это модельное время, а не текущее время браузера.
 */
import { cn } from '@/shared/lib/cn'
import { formatAt, NO_DATA } from '@/shared/lib/format'
import { Tooltip } from './Tooltip'

export const CLOCK_HINT = 'Модельное время, стоит на месте'

export interface ClockTimeProps {
  /** Момент ISO 8601 со смещением сценария (`Clock.now_at`); `null` — «Нет данных». */
  at: string | null | undefined
  /** Подпись после времени: «часы сценария». Без подписи — только время. */
  label?: string
  /** Подсказка «Модельное время, стоит на месте». По умолчанию — да. */
  hint?: boolean
  className?: string
}

export function ClockTime({ at, label, hint = true, className }: ClockTimeProps) {
  const text = formatAt(at)
  const missing = text === NO_DATA
  const body = (
    <span
      tabIndex={hint ? 0 : undefined}
      className={cn('inline-flex h-fit items-baseline gap-1.5 rounded-[6px] whitespace-nowrap', hint && 'focus-ring', className)}
    >
      {missing ? (
        <span className="type-secondary text-ink-3">{NO_DATA}</span>
      ) : (
        <time dateTime={at ?? undefined} className="type-mono text-ink">
          {text}
        </time>
      )}
      {label ? <span className="type-secondary text-ink-3">· {label}</span> : null}
    </span>
  )
  return hint ? <Tooltip content={CLOCK_HINT}>{body}</Tooltip> : body
}
