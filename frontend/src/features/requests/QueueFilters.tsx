/**
 * Фильтры очереди (DESIGN §3.6) одной строкой: «Площадка», «Состояние» и «Приоритет» (три переключаемые метки-значка).
 * Значения живут в адресе (`?point=&priority=&state=`, app/url.ts) и переживают перезагрузку.
 */
import { RotateCcw } from 'lucide-react'
import type { Point, QueueFilters as Filters, RequestPriority } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { PRIORITY_TEXT, PriorityChip, Select, TextButton, Tooltip, type SelectOption } from '@/shared/ui'
import { activeFiltersText, hasActiveFilters, pointShortName, PRIORITY_ORDER, STATE_FILTER_TEXT, stateFilterValue, statesForFilter, type StateFilterValue } from './display'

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
    { value: ALL_POINTS, label: 'Везде' },
    ...points.map((p) => ({ value: p.id, label: pointShortName(points, p.id) })),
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
      {/* Одна строка: площадка, состояние и три метки приоритета (значком; слово — в подсказке и для диктора). */}
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1">
        <Select
          aria-label="Площадка"
          options={pointOptions}
          value={filters.pointId ?? ALL_POINTS}
          onValueChange={(v) => onChange({ ...filters, pointId: v === ALL_POINTS ? null : v })}
          className={cn('h-9! gap-1! px-2! text-[13px]!', filters.pointId && 'border-blue!')}
        />
        <Select
          aria-label="Состояние"
          options={stateOptions}
          // '' — показать «Несколько» и не переводить список из управляемого в неуправляемый.
          value={stateValue === 'mixed' ? ('' as Exclude<StateFilterValue, 'mixed'>) : stateValue}
          placeholder="Несколько"
          onValueChange={(v) => onChange({ ...filters, states: statesForFilter(v) })}
          className={cn('h-9! gap-1! px-2! text-[13px]!', filters.states.length > 0 && 'border-blue!')}
        />
        <div role="group" aria-label="Приоритет" className="flex gap-0.5">
          {PRIORITY_ORDER.map((p) => {
            const pressed = filters.priorities.includes(p)
            return (
              <Tooltip key={p} content={`Приоритет: ${PRIORITY_TEXT[p].toLowerCase()}`}>
                <button
                  type="button"
                  aria-pressed={pressed}
                  aria-label={PRIORITY_TEXT[p]}
                  onClick={() => togglePriority(p)}
                  className={cn(
                    'grid size-8 place-items-center rounded-pill border focus-ring',
                    'transition-[background,border-color] duration-(--dur-fast) ease-glass',
                    pressed ? 'border-blue bg-blue-soft' : 'border-field-line bg-field hover:bg-field-strong',
                  )}
                >
                  <PriorityChip priority={p} iconOnly />
                </button>
              </Tooltip>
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
