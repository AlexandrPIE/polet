/**
 * Маршрут текущей сцены по контракту API (ARCHITECTURE §8, §13.4).
 *
 * Дрон и вертолёт — модельная воздушная линия (`GET /routes/air`), автомобиль — дорога (`GET /routes/road`).
 * Гонки: запросы — TanStack Query с ключом `[пункт А, пункт Б]` и `AbortSignal`; предыдущие данные не
 * подставляются, а ответ дополнительно сверяется с текущими пунктами. Поэтому при быстрой смене
 * пункта назначения на карте остаётся маршрут последнего выбора.
 */
import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { retryRoadRoute, useAirRoute, useRoadRoute, type AirRoute, type RoadRoute } from '@/api/queries'
import { isApiError } from '@/api/client'
import { formatMeters } from '@/shared/lib/format'
import type { Mode } from '@/shared/ui'
import type { GeometryReadiness } from './animation'
import type { LngLat } from './geometry'
import type { Endpoints } from './scene'

export type RouteKind = 'air' | 'road'

export interface SceneRoute {
  /** Пункты выбраны и различаются. */
  active: boolean
  /** Пункты совпадают — маршрута нет, под блоком А/Б подсказка (DESIGN §7). */
  samePoints: boolean
  kind: RouteKind
  readiness: GeometryReadiness
  /** Линия текущего маршрута — только если ответ совпадает с текущими пунктами. */
  coordinates: LngLat[] | null
  /** Длина из API, метры. */
  distanceM: number | null
  air: AirRoute | null
  road: RoadRoute | null
  /** Почему нет дорожного маршрута (для плашки «Маршрут по дорогам не найден»). */
  failure: string | null
  retry: (() => void) | null
  retrying: boolean
}

export const routeKindOf = (mode: Mode): RouteKind => (mode === 'car' ? 'road' : 'air')

/** Причина отсутствия дорожного маршрута — по-русски, с числами. */
export function roadFailureReason(road: RoadRoute | null, error: unknown): string | null {
  if (road) {
    switch (road.status) {
      case 'ok':
        return road.geometry ? null : 'Сервис маршрутов не вернул геометрию дороги'
      case 'not_found':
        return 'Между пунктами нет проезда по дорогам OSM'
      case 'snap_too_far': {
        const far = [road.snap_origin_m, road.snap_destination_m].filter((v): v is number => typeof v === 'number')
        const worst = far.length ? Math.max(...far) : null
        return worst !== null
          ? `Ближайшая дорога в ${formatMeters(worst)} от пункта — дальше допустимой привязки`
          : 'Ближайшая дорога слишком далеко от пункта'
      }
      case 'unavailable':
        return 'Сервис маршрутов OSRM недоступен, в кэше маршрута нет'
    }
  }
  if (error) {
    if (isApiError(error)) {
      if (error.code === 'not_implemented') return 'Сервер пока не строит дорожные маршруты'
      return error.message
    }
    return 'Не удалось получить маршрут'
  }
  return null
}

export function useSceneRoute(endpoints: Endpoints | null, mode: Mode): SceneRoute {
  const o = endpoints?.originId ?? null
  const d = endpoints?.destinationId ?? null
  const active = Boolean(o && d && o !== d)
  const samePoints = Boolean(o && d && o === d)
  const kind = routeKindOf(mode)
  const air = useAirRoute(o, d, kind === 'air')
  const road = useRoadRoute(o, d, kind === 'road')
  const client = useQueryClient()

  const matches = (r: { origin_id: string; destination_id: string } | undefined) =>
    r !== undefined && r.origin_id === o && r.destination_id === d

  const airData = matches(air.data) ? air.data! : null
  const roadData = matches(road.data) ? road.data! : null

  const retry = useCallback(() => {
    if (!o || !d) return
    void retryRoadRoute(client, o, d).catch(() => {})
  }, [client, o, d])

  if (!active) {
    return {
      active,
      samePoints,
      kind,
      readiness: 'none',
      coordinates: null,
      distanceM: null,
      air: null,
      road: null,
      failure: null,
      retry: null,
      retrying: false,
    }
  }

  if (kind === 'air') {
    const coords = (airData?.geometry.coordinates as LngLat[] | undefined) ?? null
    const pending = !airData && (air.isPending || air.isFetching)
    return {
      active,
      samePoints,
      kind,
      readiness: coords && coords.length >= 2 ? 'ready' : pending ? 'pending' : 'none',
      coordinates: coords,
      distanceM: airData?.distance_m ?? null,
      air: airData,
      road: null,
      failure: !airData && air.isError ? 'Не удалось получить модельную линию маршрута' : null,
      retry: null,
      retrying: false,
    }
  }

  const fetching = road.isFetching
  const ok = roadData?.status === 'ok' && roadData.geometry && roadData.geometry.coordinates.length >= 2
  const failure = ok ? null : roadFailureReason(roadData, road.isError ? road.error : null)
  return {
    active,
    samePoints,
    kind,
    readiness: ok ? 'ready' : (!roadData && !road.isError) || fetching ? 'pending' : 'none',
    coordinates: ok ? (roadData!.geometry!.coordinates as LngLat[]) : null,
    distanceM: ok ? roadData!.distance_m : null,
    air: null,
    road: roadData,
    failure: fetching ? null : failure,
    retry,
    retrying: fetching && (road.isError || (roadData !== null && !ok)),
  }
}
