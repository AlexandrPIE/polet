import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { NO_DATA } from '@/shared/lib/format'

export interface Column<Row> {
  key: string
  header: ReactNode
  /** Значение ячейки, уже отформатированное (format.ts). `null`/`undefined` → «Нет данных». */
  cell: (row: Row) => ReactNode
  align?: 'left' | 'right' | 'center'
  /** Ширина столбца (CSS). */
  width?: string
  /** Первый столбец — заголовок строки (th scope="row"). */
  rowHeader?: boolean
}

export interface DataTableProps<Row> {
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  getRowKey: (row: Row, index: number) => string
  /** Заголовок таблицы для диктора (может быть скрыт визуально). */
  caption: ReactNode
  captionHidden?: boolean
  empty?: ReactNode
  /** Подсветить строку (выбранный вариант). */
  isRowSelected?: (row: Row) => boolean
  dense?: boolean
  className?: string
}

/** Таблица на плотном стекле: числа справа и моноширинными цифрами, отсутствующее — «Нет данных». */
export function DataTable<Row>({
  columns,
  rows,
  getRowKey,
  caption,
  captionHidden = true,
  empty = 'Нет строк',
  isRowSelected,
  dense,
  className,
}: DataTableProps<Row>) {
  const pad = dense ? 'px-2.5 py-1.5' : 'px-3 py-2'
  return (
    <div className={cn('min-w-0 overflow-x-auto', className)}>
      <table className="w-full border-collapse text-[13px] leading-[18px] tabular-nums">
        <caption className={cn(captionHidden ? 'sr-only' : 'type-section pb-2 text-left text-ink')}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                style={{ width: c.width }}
                className={cn(
                  'sticky top-0 border-b border-sep bg-glass-strong text-[12px] leading-4 font-[550] whitespace-nowrap text-ink-3',
                  pad,
                  alignClass(c.align),
                )}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className={cn(pad, 'text-center text-ink-3')}>
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row, i) => (
              <tr
                key={getRowKey(row, i)}
                data-selected={isRowSelected?.(row) || undefined}
                className="border-b border-sep last:border-b-0 hover:bg-hover data-[selected]:bg-blue-soft"
              >
                {columns.map((c) => {
                  const v = c.cell(row)
                  const missing = v == null || v === NO_DATA
                  const Tag = c.rowHeader ? 'th' : 'td'
                  return (
                    <Tag
                      key={c.key}
                      scope={c.rowHeader ? 'row' : undefined}
                      className={cn(
                        pad,
                        alignClass(c.align),
                        c.rowHeader ? 'font-[550] text-ink-2' : 'text-ink',
                        missing && 'text-ink-3',
                      )}
                    >
                      {missing ? NO_DATA : v}
                    </Tag>
                  )
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

function alignClass(a: Column<unknown>['align']): string {
  return a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left'
}
