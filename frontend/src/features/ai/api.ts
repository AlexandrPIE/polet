/**
 * Помощник DeepSeek (ARCHITECTURE §17): состояние подключения модели. Им пользуется чат происшествия.
 */
import { useQuery } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'

export type AiProviderInfo = Schema<'AiProviderInfo'>

export const aiKeys = {
  status: ['ai', 'status'] as const,
}

export function useAiStatus() {
  return useQuery({
    queryKey: aiKeys.status,
    queryFn: ({ signal }) => api.get('/api/ai/status', { signal }),
    staleTime: 60_000,
  })
}
