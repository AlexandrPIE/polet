/**
 * Сброс демо-данных (ARCHITECTURE §15.11): `POST /api/demo/reset` удаляет планы, их симуляции и все заявки,
 * заново создаёт заявки 101–104 и переставляет дату часов сценария. Расчёты не трогает.
 * Пока backend отвечает 501 (`not_implemented`), интерфейс показывает «Сброс пока недоступен».
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, isApiError } from '@/api/client'
import { queryKeys } from '@/api/queries'
import { useWorkspace } from '@/features/workspace/store'

export function useDemoReset() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.post('/api/demo/reset'),
    onSuccess: async () => {
      // Контекст плана ссылается на заявки с прежними версиями — начинаем с чистого.
      useWorkspace.getState().resetPlan()
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.requests }),
        client.invalidateQueries({ queryKey: queryKeys.plans }),
        client.invalidateQueries({ queryKey: queryKeys.clock }),
        // Демо-архив аналитики создаётся заново от новых часов (§16.1).
        client.invalidateQueries({ queryKey: queryKeys.analytics }),
      ])
    },
  })
}

/** Backend ещё не умеет сбрасывать демо-данные. */
export function isNotImplemented(error: unknown): boolean {
  return isApiError(error) && (error.code === 'not_implemented' || error.status === 501)
}
