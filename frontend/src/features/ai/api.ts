/**
 * Помощник DeepSeek (ARCHITECTURE §17): состояние подключения модели, оценка по набору модельных сценариев.
 *
 * Оценку считает и проверяет backend (`POST /api/ai/estimates`); здесь только запросы и кэш.
 * Сохранённая оценка читается по id (`GET /api/ai/estimates/{id}`) — после перезагрузки страницы та же запись.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import type { CalcInputs } from '@/features/planning/draft'

export type AiEstimate = Schema<'AiEstimate'>
export type AiProviderInfo = Schema<'AiProviderInfo'>
export type AiEstimateStatus = AiEstimate['status']

export const aiKeys = {
  status: ['ai', 'status'] as const,
  estimate: (id: string) => ['ai', 'estimate', id] as const,
}

export function useAiStatus() {
  return useQuery({
    queryKey: aiKeys.status,
    queryFn: ({ signal }) => api.get('/api/ai/status', { signal }),
    staleTime: 60_000,
  })
}

export function useEstimate(id: string | null) {
  return useQuery({
    queryKey: aiKeys.estimate(id ?? ''),
    queryFn: ({ signal }) => api.get('/api/ai/estimates/{estimate_id}', { params: { estimate_id: id! }, signal }),
    enabled: id !== null,
    staleTime: Infinity,
    retry: 0,
  })
}

export function useCreateEstimate() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ inputs, orderId }: { inputs: CalcInputs; orderId: string | null }) =>
      api.post('/api/ai/estimates', { body: { inputs, order_id: orderId } }),
    onSuccess: (estimate) => client.setQueryData(aiKeys.estimate(estimate.id), estimate),
  })
}
