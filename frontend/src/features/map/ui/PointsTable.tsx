/**
 * Таблица точек — текстовая альтернатива карте (DESIGN §7, §8) и замена карты без WebGL (§13.3):
 * координаты и расстояние по прямой от пункта отправления (длина — из `GET /routes/air`, не считается здесь).
 * Кнопка в строке делает то же, что клик по маркеру: назначает пункт назначения или фильтрует очередь.
 */
import { useQueries } from '@tanstack/react-query'
import { airRouteQuery, type Point } from '@/api/queries'
import { formatCoords, formatDistance, NO_DATA } from '@/shared/lib/format'
import { ProvenanceTag, TextButton } from '@/shared/ui'
import type { PointClickMode } from '../scene'

export interface PointsTableProps {
  points: Point[]
  /** От какой точки показывать расстояние (обычно пункт отправления; по умолчанию — база). */
  fromId?: string | null
  clickMode?: PointClickMode
  onPointClick?: ((pointId: string) => void) | null
  destinationId?: string | null
  activePointId?: string | null
  counts?: Record<string, number> | null
}

export function PointsTable({ points, fromId, clickMode = 'none', onPointClick, destinationId, activePointId, counts }: PointsTableProps) {
  const from = fromId ?? points.find((p) => p.role === 'base')?.id ?? null
  const others = points.filter((p) => p.id !== from)
  const distances = useQueries({
    queries: others.map((p) => ({ ...airRouteQuery(from ?? '', p.id), enabled: Boolean(from) })),
  })
  const distanceOf = (id: string) => {
    const i = others.findIndex((p) => p.id === id)
    if (i < 0) return null
    const q = distances[i]
    return q?.data && q.data.origin_id === from && q.data.destination_id === id ? q.data.distance_m : null
  }
  const fromName = points.find((p) => p.id === from)?.name
  const action = clickMode === 'destination' ? 'Назначить пунктом назначения' : clickMode === 'queueFilter' ? 'Показать заявки' : null

  return (
    <table className="w-full border-collapse text-left text-[13px] leading-[18px]">
      <caption className="pb-2 text-left type-hint">
        Координаты WGS-84. Расстояние по прямой{fromName ? ` от «${fromName}»` : ''} — модельная линия.
      </caption>
      <thead>
        <tr className="border-b border-sep type-label">
          <th scope="col" className="py-1.5 pr-2 font-[550]">
            Точка
          </th>
          <th scope="col" className="py-1.5 pr-2 font-[550]">
            Координаты
          </th>
          <th scope="col" className="py-1.5 pr-2 text-right font-[550]">
            По прямой
          </th>
          {action ? <th scope="col" className="sr-only">Действие</th> : null}
        </tr>
      </thead>
      <tbody>
        {points.map((p) => {
          const d = p.id === from ? null : distanceOf(p.id)
          const count = counts?.[p.id]
          return (
            <tr key={p.id} className="border-b border-sep last:border-0" aria-current={p.id === destinationId ? 'location' : undefined}>
              <th scope="row" className="py-1.5 pr-2 font-semibold text-ink">
                {p.name}
                {count ? <span className="ml-1.5 font-normal text-ink-3">· заявок: {count}</span> : null}
              </th>
              <td className="py-1.5 pr-2">
                <span className="type-mono text-ink-2">{formatCoords(p.lat, p.lon)}</span>{' '}
                <ProvenanceTag kind={p.provenance.kind} source={p.provenance.source_id ?? undefined} note={p.provenance.note} />
              </td>
              <td className="py-1.5 pr-2 text-right whitespace-nowrap text-ink-2">
                {p.id === from ? 'отсюда' : d !== null ? formatDistance(d) : from ? '…' : NO_DATA}
              </td>
              {action && onPointClick ? (
                <td className="py-1.5 text-right">
                  <TextButton
                    aria-label={`${action}: ${p.name}`}
                    aria-pressed={clickMode === 'queueFilter' ? activePointId === p.id : undefined}
                    onClick={() => onPointClick(p.id)}
                  >
                    {clickMode === 'queueFilter' && activePointId === p.id ? 'Снять фильтр' : action}
                  </TextButton>
                </td>
              ) : null}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
