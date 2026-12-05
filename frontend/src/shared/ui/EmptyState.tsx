import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

/** Пустое состояние: «Сохранённых заявок пока нет» + действие. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: ReactNode
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('grid justify-items-center gap-2 rounded-card border border-dashed border-field-line px-5 py-7 text-center', className)}>
      {icon ? <div className="mb-1 grid size-10 place-items-center rounded-card bg-track text-ink-3">{icon}</div> : null}
      <p className="type-section text-ink">{title}</p>
      {children ? <div className="type-secondary max-w-72 text-ink-2">{children}</div> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}
