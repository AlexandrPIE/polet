/**
 * Операции с заявками (ARCHITECTURE §12, §15.3): создать, изменить с ожидаемой версией, отменить;
 * и список планов в работе для сводки очереди.
 *
 * После успешной операции ответ (`RequestRow`) кладётся в кэш заявки, а очередь перечитывается
 * (`queryKeys.requests` — общий префикс списка и записей), поэтому новая строка встаёт на своё место
 * без перезагрузки, а счётчики у маркеров обновляются вместе со списком.
 */
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import { queryKeys, requestQuery, type RequestRow } from '@/api/queries'
import type { RequestCreate, RequestUpdate } from './form'

export type PlanSummary = Schema<'PlanSummary'>
export type PlanStatus = PlanSummary['status']

const ACTIVE_PLAN_STATUSES: PlanStatus[] = ['confirmed', 'in_progress']

/** Планы в работе: `GET /api/plans?status=confirmed&status=in_progress`. */
export const activePlansQuery = queryOptions({
  queryKey: [...queryKeys.plans, 'list', { status: ACTIVE_PLAN_STATUSES }] as const,
  queryFn: ({ signal }) => api.get('/api/plans', { query: { status: ACTIVE_PLAN_STATUSES }, signal }),
})

export function useActivePlans() {
  return useQuery(activePlansQuery)
}

function settle(client: QueryClient, row: RequestRow): Promise<void> {
  client.setQueryData(queryKeys.request(row.id), row)
  return client.invalidateQueries({ queryKey: queryKeys.requests, refetchType: 'active' })
}

export function useCreateRequest() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: RequestCreate) => api.post('/api/requests', { body }),
    onSuccess: (row) => settle(client, row),
  })
}

export function useUpdateRequest(id: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: RequestUpdate) => api.patch('/api/requests/{request_id}', { params: { request_id: id }, body }),
    onSuccess: (row) => settle(client, row),
  })
}

export function useCancelRequest(id: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (expectedVersion: number) =>
      api.post('/api/requests/{request_id}/cancel', { params: { request_id: id }, body: { expected_version: expectedVersion } }),
    onSuccess: (row) => settle(client, row),
  })
}

/** Перечитать заявку с сервера (кнопка «Обновить» при конфликте версий) и обновить очередь. */
export async function refreshRequest(client: QueryClient, id: number): Promise<RequestRow> {
  const row = await client.fetchQuery({ ...requestQuery(id), staleTime: 0 })
  await client.invalidateQueries({ queryKey: queryKeys.requests, refetchType: 'active' })
  return row
}
