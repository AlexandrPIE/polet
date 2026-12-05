/**
 * Запросы режима «Сценарии» (ARCHITECTURE §9, §12).
 *
 * - Расчёт со сценариями — общий запрос `orderQuery` (ключ `queryKeys.order(id)`).
 * - Различия входов — `GET /orders/{id}/scenarios/diff?a&b`; ключ вложен в ключ расчёта,
 *   поэтому любая инвалидация расчёта перечитывает и различия.
 * - Сохранение сценария (`PUT`) возвращает весь расчёт, но в кэш кладётся только сохранённый сценарий:
 *   ответы двух столбцов могут прийти в любом порядке, и итоги одного столбца не должны откатывать другой.
 */
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import { queryKeys, type OrderDetail } from '@/api/queries'
import type { CalcInputs } from './inputs'

export type Scenario = Schema<'Scenario'>
export type ScenarioDiff = Schema<'ScenarioDiff'>

export const scenarioDiffKey = (orderId: string, a: string, b: string) => [...queryKeys.order(orderId), 'diff', a, b] as const

export function scenarioDiffQuery(orderId: string, a: string, b: string) {
  return queryOptions({
    queryKey: scenarioDiffKey(orderId, a, b),
    queryFn: ({ signal }) =>
      api.get('/api/orders/{order_id}/scenarios/diff', { params: { order_id: orderId }, query: { a, b }, signal }),
  })
}

/** Различия входов базового (a) и осторожного (b). Нет одного из сценариев — запроса нет. */
export function useScenarioDiff(orderId: string, a: string | null | undefined, b: string | null | undefined) {
  const ok = Boolean(a && b)
  return useQuery({ ...scenarioDiffQuery(orderId, a ?? '', b ?? ''), enabled: ok })
}

/** Положить в кэш расчёта только один сценарий из ответа сервера. */
export function mergeScenario(client: QueryClient, orderId: string, detail: OrderDetail, scenarioId: string): void {
  const fresh = detail.scenarios.find((s) => s.id === scenarioId)
  client.setQueryData<OrderDetail>(queryKeys.order(orderId), (prev) => {
    if (!prev || !fresh) return detail
    const known = prev.scenarios.some((s) => s.id === scenarioId)
    return {
      ...prev,
      title: detail.title,
      status: detail.status,
      updated_at: detail.updated_at,
      scenarios: known ? prev.scenarios.map((s) => (s.id === scenarioId ? fresh : s)) : [...prev.scenarios, fresh],
    }
  })
}

/** После сохранения: различия и список расчётов (сводка базового) перечитываются. */
export function afterScenarioSaved(client: QueryClient, orderId: string): void {
  void client.invalidateQueries({ queryKey: [...queryKeys.order(orderId), 'diff'] })
  void client.invalidateQueries({ queryKey: queryKeys.orders, exact: true })
}

/** `PUT /orders/{id}/scenarios/{sid}`: новые входы → пересчёт и сохранение. */
export function saveScenario(orderId: string, scenarioId: string, inputs: CalcInputs, signal?: AbortSignal): Promise<OrderDetail> {
  return api.put('/api/orders/{order_id}/scenarios/{scenario_id}', {
    params: { order_id: orderId, scenario_id: scenarioId },
    body: { inputs },
    signal,
  })
}

/** «Создать осторожный сценарий»: копия входов базового + погода «Осторожная». 409 — причина в ошибке. */
export function useCreateCautious(orderId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.post('/api/orders/{order_id}/scenarios', { params: { order_id: orderId } }),
    onSuccess: (detail) => {
      client.setQueryData(queryKeys.order(orderId), detail)
      afterScenarioSaved(client, orderId)
    },
    // 409 «уже создан» (другая вкладка) или «базовый не рассчитан» — перечитать расчёт.
    onError: () => client.invalidateQueries({ queryKey: queryKeys.order(orderId), exact: true }),
  })
}
