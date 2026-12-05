/**
 * Метки заявки (DESIGN §3.6, §6, §7): приоритет и состояние — всегда словом.
 * Приоритет различается без цвета: формой значка (▲ ◆ ●) и текстом.
 */
import { cn } from '@/shared/lib/cn'

/** `RequestPriority` контракта (ARCHITECTURE §15.3). */
export type RequestPriority = 'emergency' | 'urgent' | 'routine'
/** `RequestState` контракта (ARCHITECTURE §15.3). */
export type RequestState = 'open' | 'assigned' | 'in_transit' | 'delivered' | 'cancelled'

export const PRIORITY_TEXT: Record<RequestPriority, string> = {
  emergency: 'Аварийная',
  urgent: 'Срочная',
  routine: 'Плановая',
}

export const REQUEST_STATE_TEXT: Record<RequestState, string> = {
  open: 'Открыта',
  assigned: 'Назначена',
  in_transit: 'В пути',
  delivered: 'Доставлена',
  cancelled: 'Отменена',
}

const priorityClass: Record<RequestPriority, string> = {
  emergency: 'text-fail',
  urgent: 'text-risk',
  routine: 'text-ink-3',
}

/** ▲ — аварийная, ◆ — срочная, ● — плановая. */
function PriorityMark({ priority }: { priority: RequestPriority }) {
  return (
    <svg aria-hidden viewBox="0 0 10 10" className="size-2.5 shrink-0" fill="currentColor">
      {priority === 'emergency' ? <path d="M5 .8 9.6 9.2H.4z" /> : null}
      {priority === 'urgent' ? <path d="M5 .3 9.7 5 5 9.7.3 5z" /> : null}
      {priority === 'routine' ? <circle cx="5" cy="5" r="3.6" /> : null}
    </svg>
  )
}

/** `iconOnly` — только значок (слово — у владельца метки: `aria-label` и подсказка кнопки). */
export function PriorityChip({ priority, iconOnly, className }: { priority: RequestPriority; iconOnly?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-fit w-fit items-center gap-1.5 text-[12px] leading-4 font-semibold whitespace-nowrap',
        priorityClass[priority],
        className,
      )}
    >
      <PriorityMark priority={priority} />
      {iconOnly ? null : PRIORITY_TEXT[priority]}
    </span>
  )
}

const stateClass: Record<RequestState, string> = {
  open: 'bg-track text-ink-2',
  assigned: 'bg-blue-soft text-blue',
  in_transit: 'bg-blue-soft text-blue',
  delivered: 'bg-ok-bg text-ok',
  cancelled: 'bg-nodata-bg text-ink-3 line-through decoration-1',
}

export function RequestStateChip({ state, className }: { state: RequestState; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-fit w-fit items-center rounded-pill px-2 py-[3px] text-[12px] leading-4 font-semibold whitespace-nowrap',
        stateClass[state],
        className,
      )}
    >
      {REQUEST_STATE_TEXT[state]}
    </span>
  )
}
