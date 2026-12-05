/**
 * Фильтры очереди (DESIGN §3.6): «Площадка», «Приоритет» (три переключаемые метки), «Состояние».
 * Значения живут в адресе (`?point=&priority=&state=`, app/url.ts) и переживают перезагрузку.
 */
import { RotateCcw } from 'lucide-react'
import type { Point, QueueFilters as Filters, RequestPriority } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { PriorityChip, Select, TextButton, type SelectOption } from '@/shared/ui'
import { activeFiltersText, hasActiveFilters, PRIORITY_ORDER, STATE_FILTER_TEXT, stateFilterValue, statesForFilter, type StateFilterValue } from './display'

const ALL_POINTS = 'all'

export function QueueFiltersBar({
  filters,
  points,
  onChange,
}: {
  filters: Filters
  points: readonly Point[]
  onChange: (next: Filters) => void
}) {
  const pointOptions: SelectOption[] = [
    { value: ALL_POINTS, label: 'Все' },
    ...points.map((p) => ({ value: p.id, label: p.name })),
  ]
  const stateValue = stateFilterValue(filters.states)
  const stateOptions: SelectOption<Exclude<StateFilterValue, 'mixed'>>[] = (
    Object.keys(STATE_FILTER_TEXT) as Exclude<StateFilterValue, 'mixed'>[]
  ).map((value) => ({ value, label: STATE_FILTER_TEXT[value] }))

  function togglePriority(p: RequestPriority) {
    const has = filters.priorities.includes(p)
    const next = has ? filters.priorities.filter((x) => x !== p) : PRIORITY_ORDER.filter((x) => x === p || filters.priorities.includes(x))
    onChange({ ...filters, priorities: next })
  }

  const active = hasActiveFilters(filters)

  return (
    <div role="group" aria-label="Фильтры очереди" className="grid min-w-0 gap-2">
      <div className="grid grid-cols-2 gap-2">
        <div className="grid min-w-0 gap-1">
          <span className="type-label">Площадка</span>
          <Select
            aria-label="Площадка"
            options={pointOptions}
            value={filters.pointId ?? ALL_POINTS}
            onValueChange={(v) => onChange({ ...filters, pointId: v === ALL_POINTS ? null : v })}
            className={cn('h-9 text-[13px]', filters.pointId && 'border-blue')}
          />
        </div>
        <div className="grid min-w-0 gap-1">
          <span className="type-label">Состояние</span>
          <Select
            aria-label="Состояние"
            options={stateOptions}
            // '' — показать «Несколько» и не переводить список из управляемого в неуправляемый.
            value={stateValue === 'mixed' ? ('' as Exclude<StateFilterValue, 'mixed'>) : stateValue}
            placeholder="Несколько"
            onValueChange={(v) => onChange({ ...filters, states: statesForFilter(v) })}
            className={cn('h-9 text-[13px]', filters.states.length > 0 && 'border-blue')}
          />
        </div>
      </div>
      <div className="grid min-w-0 gap-1">
        <span id="queue-filter-priority" className="type-label">
          Приоритет
        </span>
        <div role="group" aria-labelledby="queue-filter-priority" className="grid grid-cols-3 gap-1">
          {PRIORITY_ORDER.map((p) => {
            const pressed = filters.priorities.includes(p)
            return (
              <button
                key={p}
                type="button"
                aria-pressed={pressed}
                onClick={() => togglePriority(p)}
                className={cn(
                  'inline-flex h-8 min-w-0 items-center justify-center rounded-pill border px-1.5 focus-ring',
                  'transition-[background,border-color] duration-(--dur-fast) ease-glass',
                  pressed ? 'border-blue bg-blue-soft' : 'border-field-line bg-field hover:bg-field-strong',
                )}
              >
                <PriorityChip priority={p} />
              </button>
            )
          })}
        </div>
      </div>
      {active ? (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <p className="min-w-0 truncate text-[12px] leading-4 text-ink-2">
            <span className="text-ink-3">Фильтр: </span>
            {activeFiltersText(filters, points)}
          </p>
          <TextButton onClick={() => onChange({ pointId: null, priorities: [], states: [] })} className="inline-flex shrink-0 items-center gap-1 px-1.5">
            <RotateCcw aria-hidden className="size-3.5" />
            Сбросить
          </TextButton>
        </div>
      ) : null}
    </div>
  )
}
