/**
 * Сравнение вариантов плана (DESIGN §3.7 п. 3): «Порожний» и «С № 102» для одного транспорта, одной прямой
 * заявки, одного старта и одинаковых условий. Выбранный вариант — синий заголовок столбца.
 * Времена — моноширинным. Пока идёт пересчёт, прежние числа приглушены, вёрстка не прыгает.
 */
import { cn } from '@/shared/lib/cn'
import type { Cell, ComparisonRow } from './display'

export interface ComparisonTableProps {
  rows: readonly ComparisonRow[]
  emptyTitle: string
  /** `null` — выбран порожний возврат: один столбец. */
  withReturnTitle: string | null
  chosen: 'empty' | 'with_return'
  pending?: boolean
  caption: string
}

export function ComparisonTable({ rows, emptyTitle, withReturnTitle, chosen, pending, caption }: ComparisonTableProps) {
  const two = withReturnTitle !== null
  return (
    <div
      className={cn('overflow-hidden rounded-card border border-field-line bg-field transition-opacity duration-(--dur-fast)', pending && 'opacity-60')}
      aria-busy={pending || undefined}
    >
      <table className="w-full table-fixed border-collapse text-[12.5px] leading-[17px]">
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          <col className={two ? 'w-[38%]' : 'w-[52%]'} />
          <col />
          {two ? <col /> : null}
        </colgroup>
        <thead>
          <tr className="border-b border-sep">
            <th scope="col" className="px-2.5 py-2 text-left font-[550] text-ink-3">
              <span className="sr-only">Показатель</span>
            </th>
            <HeaderCell title={emptyTitle} chosen={chosen === 'empty'} />
            {two ? <HeaderCell title={withReturnTitle} chosen={chosen === 'with_return'} /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b border-sep last:border-b-0">
              <th scope="row" className="px-2.5 py-1.5 text-left align-top font-[450] text-ink-2">
                {row.label}
              </th>
              <ValueCell cell={row.empty} chosen={chosen === 'empty'} />
              {two && row.withReturn ? <ValueCell cell={row.withReturn} chosen={chosen === 'with_return'} /> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function HeaderCell({ title, chosen }: { title: string; chosen: boolean }) {
  return (
    <th
      scope="col"
      className={cn('px-2.5 py-2 text-left align-bottom text-[12.5px] font-semibold', chosen ? 'bg-blue-soft text-blue' : 'text-ink')}
    >
      {title}
      {chosen ? <span className="sr-only"> — выбранный вариант</span> : null}
    </th>
  )
}

function ValueCell({ cell, chosen }: { cell: Cell; chosen: boolean }) {
  return (
    <td className={cn('px-2.5 py-1.5 align-top tabular-nums', chosen && 'bg-blue-soft')}>
      <span
        className={cn(
          cell.mono ? 'type-mono text-[12.5px]' : 'font-[550]',
          cell.tone === 'muted' ? 'text-ink-3 font-[450]' : cell.tone === 'risk' ? 'text-risk' : 'text-ink',
        )}
      >
        {cell.text}
      </span>
      {cell.note ? <span className="block text-[11.5px] leading-4 font-semibold text-risk">{cell.note}</span> : null}
    </td>
  )
}
