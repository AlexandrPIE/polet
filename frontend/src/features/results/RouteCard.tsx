/**
 * Карточка «Маршрут» (DESIGN §3.1 п. 4): длина воздушного плеча (модельная линия) и дорожного (OSRM / OSM,
 * дата получения) или причина, почему дороги нет; кнопка «Тарифы и параметры транспорта».
 * Источник чисел — `resolved.air_route` / `resolved.road_route` результата; до расчёта — маршруты карты.
 */
import { Route, SlidersHorizontal } from 'lucide-react'
import { cn } from '@/shared/lib/cn'
import { formatDate, formatDistance } from '@/shared/lib/format'
import { Button, Card, Skeleton } from '@/shared/ui'
import type { AirRoute, CalculationResult, RoadRoute, Source } from './labels'
import { Prov } from './Prov'

export interface RouteCardProps {
  result: CalculationResult | null
  /** Маршруты для показа до расчёта (запросы карты). */
  airRoute?: AirRoute | null
  roadRoute?: RoadRoute | null
  roadLoading?: boolean
  /** Причина отсутствия дорожного маршрута (если известна точнее, чем статус). */
  roadReason?: string | null
  onOpenTariffs?: () => void
  sources?: readonly Source[] | null
  className?: string
}

const ROAD_STATUS_TEXT: Record<RoadRoute['status'], string> = {
  ok: '',
  not_found: 'Между пунктами нет проезда по дорогам OSM',
  snap_too_far: 'Ближайшая дорога дальше допустимой привязки',
  unavailable: 'Сервис маршрутов недоступен',
}

export function RouteCard({ result, airRoute, roadRoute, roadLoading, roadReason, onOpenTariffs, sources, className }: RouteCardProps) {
  const air = result?.resolved.air_route ?? airRoute ?? null
  const road = result?.resolved.road_route ?? roadRoute ?? null
  return (
    <Card className={cn('gap-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-section text-ink">Маршрут</h3>
        <Route aria-hidden className="size-4 text-ink-4" />
      </div>
      <dl className="grid gap-1.5 text-[13px] leading-[18px]">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-ink-2">По воздуху</dt>
          <dd className="flex items-center gap-1.5 text-right">
            {air ? (
              <>
                <b className="font-semibold text-ink tabular-nums">{formatDistance(air.distance_m)}</b>
                <span className="text-ink-3">модельная линия</span>
                <Prov value={air.provenance} sources={sources} />
              </>
            ) : (
              <span className="text-ink-3">Нет данных</span>
            )}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-ink-2">По дороге</dt>
          <dd className="flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 text-right">
            {roadLoading && !road ? (
              <Skeleton className="h-4 w-32" rounded="pill" />
            ) : road && road.status === 'ok' ? (
              <>
                <b className="font-semibold text-ink tabular-nums">{formatDistance(road.distance_m)}</b>
                <span className="text-ink-3">OSRM / OSM{road.fetched_at ? `, получен ${formatDate(road.fetched_at)}` : ''}</span>
                <Prov value={road.provenance} sources={sources} />
              </>
            ) : road ? (
              <span className="text-ink-2">
                <b className="font-semibold text-ink">Маршрут по дорогам не найден</b>
                <span className="block text-ink-3">{roadReason ?? ROAD_STATUS_TEXT[road.status]}</span>
              </span>
            ) : (
              <span className="text-ink-3">Нет данных</span>
            )}
          </dd>
        </div>
      </dl>
      <p className="type-hint">Длина воздушного плеча — по земле; линия на карте — модель, не траектория и не разрешение на полёт.</p>
      {onOpenTariffs ? (
        <Button variant="secondary" icon={<SlidersHorizontal aria-hidden className="size-4" />} onClick={onOpenTariffs} block>
          Тарифы и параметры транспорта
        </Button>
      ) : null}
    </Card>
  )
}
