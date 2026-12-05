/**
 * Запросы журнала (DESIGN §3.2): список расчётов, список планов рейсов, удаление расчёта, открытие расчёта.
 *
 * Ключи — общие (`queryKeys` из api/queries.ts): список расчётов живёт под `['orders']`, планов — под `['plans']`,
 * поэтому любая инвалидация этих префиксов (сохранение расчёта, подтверждение плана) обновляет журнал
 * без перезагрузки. При каждом открытии журнала списки перечитываются (staleTime 0).
 */
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import { orderQuery, queryKeys } from '@/api/queries'

export type OrderSummary = Schema<'OrderSummary'>
export type PlanSummary = Schema<'PlanSummary'>
export type OrderDetail = Schema<'OrderDetail'>

export const ordersListQuery = queryOptions({
  queryKey: queryKeys.orders,
  queryFn: ({ signal }) => api.get('/api/orders', { signal }),
})

export const plansListQuery = queryOptions({
  queryKey: queryKeys.plans,
  queryFn: ({ signal }) => api.get('/api/plans', { query: {}, signal }),
})

export function useOrdersList() {
  return useQuery(ordersListQuery)
}

export function usePlansList() {
  return useQuery(plansListQuery)
}

/**
 * Удалить расчёт. Демо-расчёт backend не удаляет (409 `conflict`) — ошибка возвращается вызывающему
 * и показывается у карточки. При успехе расчёт сразу убирается из списка, затем список перечитывается.
 */
export function useDeleteOrder() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (orderId: string) => api.delete('/api/orders/{order_id}', { params: { order_id: orderId } }),
    onSuccess: (_data, orderId) => {
      client.setQueryData<OrderSummary[]>(queryKeys.orders, (prev) => prev?.filter((o) => o.id !== orderId))
      client.removeQueries({ queryKey: queryKeys.order(orderId), exact: true })
    },
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.orders, exact: true }),
  })
}

/** Сохранённый расчёт со сценариями — всегда свежий с сервера (для «Открыть»). */
export function fetchOrderDetail(client: QueryClient, orderId: string): Promise<OrderDetail> {
  return client.fetchQuery({ ...orderQuery(orderId), staleTime: 0 })
}
