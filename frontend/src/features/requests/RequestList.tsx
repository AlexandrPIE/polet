/**
 * Список очереди (DESIGN §3.6): строки в порядке ответа сервера, интерфейс их не пересортировывает.
 * Строка — кнопка на всю ширину; выбранная — `--blue-soft` с синим контуром. У назначенной заявки
 * вместо состояния — ссылка-метка «План № 1» (отдельный элемент рядом с кнопкой, не внутри неё).
 */
import { Clock } from 'lucide-react'
import { Link } from 'react-router'
import type { RequestRow } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { PriorityChip, RequestStateChip } from '@/shared/ui'
import { cargoLine, contextLine, deadlineInfo, routeLine, type PointLike } from './display'

export function RequestList({
  items,
  points,
  clockAt,
  selectedId,
  onSelect,
}: {
  items: readonly RequestRow[]
  points: readonly PointLike[] | undefined
  clockAt: string | null | undefined
  selectedId: number | null
  onSelect: (id: number) => void
}) {
  return (
    <ul aria-label="Заявки в порядке очереди" className="grid gap-2">
      {items.map((r) => (
        <li key={r.id} className="relative">
          <RequestRowButton row={r} points={points} clockAt={clockAt} selected={r.id === selectedId} onSelect={onSelect} />
          {r.state === 'assigned' && r.plan_id !== null ? (
            <Link
              to={`/plans/${r.plan_id}`}
              className="absolute top-2.5 right-2.5 inline-flex h-6 items-center rounded-pill bg-blue-soft px-2 text-[12px] leading-4 font-semibold text-blue underline-offset-2 focus-ring hover:underline"
            >
              План № {r.plan_id}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

export function RequestRowButton({
  row: r,
  points,
  clockAt,
  selected,
  onSelect,
}: {
  row: RequestRow
  points: readonly PointLike[] | undefined
  clockAt: string | null | undefined
  selected: boolean
  onSelect: (id: number) => void
}) {
  const deadline = deadlineInfo(r, clockAt)
  const context = contextLine(r, clockAt)
  const assigned = r.state === 'assigned' && r.plan_id !== null
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(r.id)}
      data-request-id={r.id}
      className={cn(
        'grid w-full gap-0.5 rounded-card border px-3 py-2.5 text-left focus-ring',
        'transition-[background,border-color,box-shadow] duration-(--dur-fast) ease-glass',
        selected
          ? 'border-blue bg-blue-soft shadow-[0_0_0_3px_var(--blue-ring)]'
          : 'border-field-line bg-field hover:border-(--glass-line) hover:bg-field-strong',
      )}
    >
      <span className="flex min-h-6 items-center gap-2.5">
        <b className="text-[14px] leading-5 font-[650] text-ink tabular-nums">№ {r.id}</b>
        <PriorityChip priority={r.priority} />
        <span className="flex-1" />
        {assigned ? (
          // Место под ссылку «План № N», которая лежит поверх строки; диктору — словами.
          <span className="sr-only">Назначена, план № {r.plan_id}</span>
        ) : (
          <RequestStateChip state={r.state} />
        )}
      </span>
      <span className="truncate text-[13px] leading-[18px] font-[550] text-ink">{cargoLine(r)}</span>
      <span className="text-[13px] leading-[18px] text-ink-2">{routeLine(r, points)}</span>
      <span className="flex flex-wrap items-center gap-x-1 text-[13px] leading-[18px] text-ink-2">
        <span className="type-mono text-[12px] text-ink-2">{deadline.until}</span>
        {deadline.delta ? (
          deadline.overdue ? (
            <span className="inline-flex items-center gap-1 font-semibold text-fail">
              <span aria-hidden>·</span>
              <Clock aria-hidden className="size-3.5" />
              {deadline.delta}
            </span>
          ) : (
            <span>· {deadline.delta}</span>
          )
        ) : null}
      </span>
      {context ? <span className="text-[13px] leading-[18px] text-ink-3">{context}</span> : null}
    </button>
  )
}
