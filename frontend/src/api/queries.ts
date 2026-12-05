/**
 * Запросы данных сервера (TanStack Query, ARCHITECTURE §13.1).
 *
 * Ключи запросов общие для всего приложения: панель очереди и карта читают одну и ту же очередь
 * (`queryKeys.requestQueue(filters)`), поэтому счётчики заявок у маркеров не расходятся со списком.
 * Предыдущие данные не подставляются (`placeholderData` не используется): компонент показывает
 * только ответ на текущий ключ (защита от гонок, §13.4).
 */
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query'
import { api, type Schema } from './client'

export type Reference = Schema<'Reference'>
export type Point = Schema<'Point'>
export type Clock = Schema<'Clock'>
export type AirRoute = Schema<'AirRoute'>
export type RoadRoute = Schema<'RoadRoute'>
export type RequestQueue = Schema<'RequestQueue'>
export type RequestRow = Schema<'RequestRow'>
export type RequestState = RequestRow['state']
export type RequestPriority = RequestRow['priority']
export type OrderDetail = Schema<'OrderDetail'>
export type PlanDetail = Schema<'PlanDetail'>

/** Фильтры очереди (параметры URL `?point=&priority=&state=`, см. app/url.ts). */
export interface QueueFilters {
  pointId: string | null
  /** Пусто — сервер показывает только открытые (§15.3). */
  states: RequestState[]
  /** Пусто — все приоритеты. */
  priorities: RequestPriority[]
}

export const EMPTY_QUEUE_FILTERS: QueueFilters = { pointId: null, states: [], priorities: [] }

/** Порядок значений в ключе не зависит от порядка в адресе. */
function normalizeFilters(f: QueueFilters): QueueFilters {
  return { pointId: f.pointId || null, states: [...f.states].sort(), priorities: [...f.priorities].sort() }
}

export const queryKeys = {
  reference: ['reference'] as const,
  clock: ['clock'] as const,
  requests: ['requests'] as const,
  requestQueue: (filters: QueueFilters) => ['requests', 'queue', normalizeFilters(filters)] as const,
  request: (id: number) => ['requests', 'item', id] as const,
  airRoute: (originId: string, destinationId: string) => ['routes', 'air', originId, destinationId] as const,
  roadRoute: (originId: string, destinationId: string) => ['routes', 'road', originId, destinationId] as const,
  orders: ['orders'] as const,
  order: (id: string) => ['orders', 'item', id] as const,
  plans: ['plans'] as const,
  plan: (id: number) => ['plans', 'item', id] as const,
  analytics: ['analytics'] as const,
  analyticsReport: (period: { days?: number; from?: string; to?: string }) => ['analytics', 'report', period] as const,
  analyticsFlight: (id: string) => ['analytics', 'flight', id] as const,
}

// ── Справочники и часы ─────────────────────────────────────────────────

export const referenceQuery = queryOptions({
  queryKey: queryKeys.reference,
  queryFn: ({ signal }) => api.get('/api/reference', { signal }),
  staleTime: Infinity,
  gcTime: Infinity,
})

export function useReference() {
  return useQuery(referenceQuery)
}

/** Часы сценария стоят (§15.2): читаем один раз, обновляем после сброса демо (invalidate). */
export const clockQuery = queryOptions({
  queryKey: queryKeys.clock,
  queryFn: ({ signal }) => api.get('/api/clock', { signal }),
  staleTime: Infinity,
})

export function useClock() {
  return useQuery(clockQuery)
}

// ── Очередь заявок ─────────────────────────────────────────────────────

export function requestQueueQuery(filters: QueueFilters) {
  const f = normalizeFilters(filters)
  return queryOptions({
    queryKey: queryKeys.requestQueue(f),
    queryFn: ({ signal }) =>
      api.get('/api/requests', {
        query: {
          point_id: f.pointId,
          state: f.states.length ? f.states : null,
          priority: f.priorities.length ? f.priorities : null,
        },
        signal,
      }),
  })
}

export function useRequestQueue(filters: QueueFilters) {
  return useQuery(requestQueueQuery(filters))
}

export function requestQuery(id: number) {
  return queryOptions({
    queryKey: queryKeys.request(id),
    queryFn: ({ signal }) => api.get('/api/requests/{request_id}', { params: { request_id: id }, signal }),
  })
}

/** Заявка по номеру; `null` или нечисловой номер — запрос не выполняется. */
export function useRequest(id: number | null | undefined) {
  const valid = typeof id === 'number' && Number.isInteger(id) && id > 0
  return useQuery({ ...requestQuery(valid ? id : 0), enabled: valid })
}

// ── Маршруты ───────────────────────────────────────────────────────────

const validPair = (o: string | null | undefined, d: string | null | undefined): o is string => Boolean(o && d && o !== d)

export function airRouteQuery(originId: string, destinationId: string) {
  return queryOptions({
    queryKey: queryKeys.airRoute(originId, destinationId),
    queryFn: ({ signal }) => api.get('/api/routes/air', { query: { origin_id: originId, destination_id: destinationId }, signal }),
    staleTime: Infinity,
    retry: 1,
  })
}

/** Модельный воздушный маршрут. Пункты не выбраны или совпадают — запроса нет. */
export function useAirRoute(originId: string | null | undefined, destinationId: string | null | undefined, enabled = true) {
  const ok = validPair(originId, destinationId)
  return useQuery({ ...airRouteQuery(ok ? originId : '', destinationId ?? ''), enabled: enabled && ok })
}

export function roadRouteQuery(originId: string, destinationId: string) {
  return queryOptions({
    queryKey: queryKeys.roadRoute(originId, destinationId),
    queryFn: ({ signal }) => api.get('/api/routes/road', { query: { origin_id: originId, destination_id: destinationId }, signal }),
    // Статусы not_found / snap_too_far — ответ, а не сбой; unavailable — повтор по кнопке.
    staleTime: 10 * 60_000,
    retry: 1,
  })
}

/** Дорожный маршрут или причина его отсутствия (`status`). */
export function useRoadRoute(originId: string | null | undefined, destinationId: string | null | undefined, enabled = true) {
  const ok = validPair(originId, destinationId)
  return useQuery({ ...roadRouteQuery(ok ? originId : '', destinationId ?? ''), enabled: enabled && ok })
}

/**
 * «Повторить» для дорожного маршрута: запрос с `refresh=true` (OSRM заново) кладётся в тот же ключ.
 * Пока запрос идёт, у запроса статус загрузки — карта и карточка показывают «Строим маршрут…».
 */
export function retryRoadRoute(client: QueryClient, originId: string, destinationId: string): Promise<RoadRoute> {
  return client.fetchQuery({
    queryKey: queryKeys.roadRoute(originId, destinationId),
    queryFn: ({ signal }) =>
      api.get('/api/routes/road', { query: { origin_id: originId, destination_id: destinationId, refresh: true }, signal }),
    staleTime: 0,
    retry: 0,
  })
}

// ── Расчёты и планы (для карты: пункты открытого объекта) ───────────────

export function orderQuery(id: string) {
  return queryOptions({
    queryKey: queryKeys.order(id),
    queryFn: ({ signal }) => api.get('/api/orders/{order_id}', { params: { order_id: id }, signal }),
  })
}

export function useOrder(id: string | null | undefined) {
  return useQuery({ ...orderQuery(id ?? ''), enabled: Boolean(id) })
}

export function planQuery(id: number) {
  return queryOptions({
    queryKey: queryKeys.plan(id),
    queryFn: ({ signal }) => api.get('/api/plans/{plan_id}', { params: { plan_id: id }, signal }),
  })
}

export function usePlan(id: number | null | undefined) {
  const valid = typeof id === 'number' && Number.isInteger(id) && id > 0
  return useQuery({ ...planQuery(valid ? id : 0), enabled: valid })
}
