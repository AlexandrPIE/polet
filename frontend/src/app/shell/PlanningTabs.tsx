/**
 * Вкладки левой панели в режиме планирования (ARCHITECTURE §13.1, DESIGN §2):
 * «Заявки» (`/requests`, `/requests/…`) и «Расчёт» (`/calc`, `/orders/:id`).
 *
 * Вкладка — это маршрут, а не локальное состояние: это ссылки с `aria-current="page"`.
 * Переключение не теряет ни фильтры очереди (параметры URL), ни открытый расчёт: каждая вкладка
 * ведёт на последний адрес, открытый в ней за сеанс.
 */
import { useEffect } from 'react'
import { Link, useLocation } from 'react-router'
import { cn } from '@/shared/lib/cn'

export type PlanningTab = 'queue' | 'calc'

const lastUrl: Record<PlanningTab, string> = { queue: '/requests', calc: '/calc' }

const TABS: { key: PlanningTab; label: string }[] = [
  { key: 'queue', label: 'Заявки' },
  { key: 'calc', label: 'Расчёт' },
]

export function PlanningTabs({ active, className }: { active: PlanningTab; className?: string }) {
  const { pathname, search } = useLocation()
  useEffect(() => {
    lastUrl[active] = pathname + search
  }, [active, pathname, search])

  return (
    <nav aria-label="Планирование" className={cn('flex h-9 shrink-0 gap-0.5 rounded-field bg-track p-[3px]', className)}>
      {TABS.map((t) => {
        const current = t.key === active
        return (
          <Link
            key={t.key}
            to={current ? pathname + search : lastUrl[t.key]}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'grid flex-1 place-items-center text-[13px] leading-[18px] font-[550] text-ink-2 focus-ring',
              'transition-[background,color,box-shadow] duration-(--dur-fast) ease-glass hover:text-ink',
              'aria-[current=page]:bg-raised aria-[current=page]:text-ink aria-[current=page]:shadow-lift',
            )}
          >
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}
