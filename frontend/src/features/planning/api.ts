/**
 * Запросы свободного расчёта (ARCHITECTURE §12, §13.2):
 *  - предварительный расчёт `POST /calculate` — ключ равен содержимому входа, задержка 300 мс, AbortSignal;
 *  - «Рассчитать» и «Сохранить» — `POST /orders` (новый) или `POST /orders/{id}/calculate`;
 *  - «Сохранить черновик» — `POST /orders` с `calculate: false` или `PUT /orders/{id}`.
 * После сохранения ответ кладётся в кэш расчёта (`queryKeys.order`), список расчётов обновляется.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, type Schema } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { OrderDraft } from '@/features/workspace/store'
import type { CalcInputs } from './draft'

export type CalculationResult = Schema<'CalculationResult'>
export type OrderDetail = Schema<'OrderDetail'>

export const PREVIEW_DELAY_MS = 300

export const calcKeys = {
  all: ['calculate'] as const,
  preview: (inputs: CalcInputs) => ['calculate', inputs] as const,
}

/** Значение, которое меняется не чаще чем раз в `delay` мс (по содержимому). */
export function useDebounced<T>(value: T, delay: number): T {
  const [state, setState] = useState(value)
  const key = JSON.stringify(value ?? null)
  useEffect(() => {
    const t = window.setTimeout(() => setState(value), delay)
    return () => window.clearTimeout(t)
  }, [key, delay])
  return state
}

/**
 * Предварительный расчёт. `inputs = null` — запроса нет (форма неполна, есть ошибки, показан сохранённый результат).
 * Пока идёт новый запрос, остаётся прежний ответ (`isPlaceholderData`) — интерфейс приглушает числа.
 */
export function useCalcPreview(inputs: CalcInputs | null) {
  const debounced = useDebounced(inputs, PREVIEW_DELAY_MS)
  const current = inputs !== null && JSON.stringify(debounced) === JSON.stringify(inputs) ? debounced : null
  const query = useQuery({
    queryKey: current ? calcKeys.preview(current) : [...calcKeys.all, 'none'],
    queryFn: ({ signal }) => api.post('/api/calculate', { body: current!, signal }),
    enabled: current !== null,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    retry: 0,
  })
  /** Ввод изменился, ответ ещё не получен (включая задержку 300 мс). */
  const waiting = inputs !== null && (current === null || query.isFetching || query.isPlaceholderData)
  return { query, waiting, data: inputs === null ? undefined : query.data }
}

/** «Рассчитать» / «Сохранить»: рассчитать и сохранить базовый сценарий. */
export function useSaveCalculation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, inputs }: { orderId: string | null; inputs: CalcInputs }) =>
      orderId
        ? api.post('/api/orders/{order_id}/calculate', { params: { order_id: orderId }, body: { inputs } })
        : api.post('/api/orders', { body: { title: null, draft: inputs, calculate: true } }),
    onSuccess: (detail) => {
      client.setQueryData(queryKeys.order(detail.id), detail)
      void client.invalidateQueries({ queryKey: queryKeys.orders })
    },
  })
}

/** «Подтвердить расчёт»: записать актуальный расчёт в журнал (`status = confirmed`). */
export function useConfirmCalculation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (orderId: string) => api.post('/api/orders/{order_id}/confirm', { params: { order_id: orderId } }),
    onSuccess: (detail) => {
      client.setQueryData(queryKeys.order(detail.id), detail)
      void client.invalidateQueries({ queryKey: queryKeys.orders })
    },
  })
}

/** «Сохранить черновик»: без расчёта, неполный черновик допустим. */
export function useSaveDraft() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, draft }: { orderId: string | null; draft: OrderDraft }) =>
      orderId
        ? api.put('/api/orders/{order_id}', { params: { order_id: orderId }, body: { draft } })
        : api.post('/api/orders', { body: { title: null, draft, calculate: false } }),
    onSuccess: (detail) => {
      client.setQueryData(queryKeys.order(detail.id), detail)
      void client.invalidateQueries({ queryKey: queryKeys.orders })
    },
  })
}

/** Базовый сценарий расчёта. */
export function baseScenario(detail: OrderDetail | undefined | null) {
  return detail?.scenarios.find((s) => s.kind === 'base') ?? detail?.scenarios[0] ?? null
}
