/**
 * Запросы и операции плана рейса (ARCHITECTURE §13.2, §15.5, §15.6):
 *  - кандидаты на обратный груз `POST /requests/{id}/return-candidates` (транспорт, старт, условия);
 *  - предпросмотр `POST /plans/preview` — ключ равен содержимому выбора, задержка 300 мс, `AbortSignal`;
 *    пока идёт новый запрос, остаётся прежний ответ (интерфейс приглушает числа);
 *  - подтверждение `POST /plans`, отмена `POST /plans/{id}/cancel`.
 * После подтверждения и отмены перечитываются очередь (`queryKeys.requests`), планы (`queryKeys.plans`)
 * и затронутые заявки; ответ кладётся в кэш плана. Кандидаты и предпросмотр только помечаются устаревшими
 * (см. `settlePlan`).
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { Mode } from '@/shared/ui'
import type { PlanConfirm, PlanDetail, PlanSelection, ScenarioParams } from './selection'

export const PREVIEW_DELAY_MS = 300

export const planKeys = {
  candidates: (forwardId: number, forwardVersion: number, mode: Mode, startAt: string | null, scenario: ScenarioParams) =>
    [...queryKeys.plans, 'candidates', forwardId, forwardVersion, mode, startAt, scenario] as const,
  candidatesAll: [...queryKeys.plans, 'candidates'] as const,
  preview: (selection: PlanSelection) => [...queryKeys.plans, 'preview', selection] as const,
  previewAll: [...queryKeys.plans, 'preview'] as const,
}

/** Значение, которое меняется не чаще чем раз в `delay` мс (по содержимому). */
function useDebounced<T>(value: T, delay: number): T {
  const [state, setState] = useState(value)
  const key = JSON.stringify(value ?? null)
  useEffect(() => {
    const t = window.setTimeout(() => setState(value), delay)
    return () => window.clearTimeout(t)
  }, [key, delay])
  return state
}

export interface CandidatesInput {
  forwardId: number
  forwardVersion: number
  mode: Mode
  startAt: string | null
  scenario: ScenarioParams
}

/** Встречные заявки с вердиктами для выбранного транспорта, старта и условий. `null` — запроса нет. */
export function useReturnCandidates(input: CandidatesInput | null) {
  return useQuery({
    queryKey: input
      ? planKeys.candidates(input.forwardId, input.forwardVersion, input.mode, input.startAt, input.scenario)
      : [...planKeys.candidatesAll, 'none'],
    queryFn: ({ signal }) =>
      api.post('/api/requests/{request_id}/return-candidates', {
        params: { request_id: input!.forwardId },
        body: { mode: input!.mode, start_at: input!.startAt, scenario: input!.scenario },
        signal,
      }),
    enabled: input !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: 0,
  })
}

/**
 * Предпросмотр плана. `selection = null` — запроса нет (данных не хватает, свой груз не заполнен).
 * Ключ — содержимое выбора: повторный выбор той же заявки берёт тот же ответ, ничего не накапливается.
 */
export function usePlanPreview(selection: PlanSelection | null) {
  const debounced = useDebounced(selection, PREVIEW_DELAY_MS)
  const current = selection !== null && JSON.stringify(debounced) === JSON.stringify(selection) ? debounced : null
  const query = useQuery({
    queryKey: current ? planKeys.preview(current) : [...planKeys.previewAll, 'none'],
    queryFn: ({ signal }) => api.post('/api/plans/preview', { body: current!, signal }),
    enabled: current !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: 0,
  })
  /** Выбор изменился, свежего ответа ещё нет (включая задержку 300 мс). */
  const waiting = selection !== null && (current === null || query.isFetching || query.isPlaceholderData)
  /** Ответ относится именно к текущему выбору и не устарел по ходу запроса. */
  const fresh = selection !== null && !waiting && query.isSuccess
  return { query, waiting, fresh, data: selection === null ? undefined : query.data }
}

/** Перечитать всё, от чего зависит экран плана: прямую заявку, кандидатов, предпросмотр, очередь. */
export async function refreshPlanInputs(client: QueryClient, forwardId: number): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.request(forwardId) }),
    client.invalidateQueries({ queryKey: planKeys.candidatesAll }),
    client.invalidateQueries({ queryKey: planKeys.previewAll }),
    client.invalidateQueries({ queryKey: queryKeys.requests, refetchType: 'active' }),
  ])
}

/** Ключ кандидатов или предпросмотра: `['plans', 'candidates' | 'preview', …]`. */
export function isPlanInputKey(key: readonly unknown[]): boolean {
  return key[0] === queryKeys.plans[0] && (key[1] === planKeys.candidatesAll[1] || key[1] === planKeys.previewAll[1])
}

/**
 * Затронутые планом заявки и списки: очередь, планы, записи заявок. Ответ кладётся в кэш плана.
 *
 * Кандидаты и предпросмотр не перечитываются сразу: после подтверждения экран плана ещё смонтирован,
 * а его заявки уже назначены — повторный `POST /plans/preview` и `return-candidates` получили бы 409.
 * Идущие запросы снимаются, записи только помечаются устаревшими — при следующем входе на экран плана
 * (в том числе после отмены) они перечитаются.
 *
 * Не дожидается перечитывания: обработчик `mutate(…, { onSuccess })` экрана (переход на `/plans/:id`)
 * должен сработать сразу, пока экран ещё смонтирован.
 */
export function settlePlan(client: QueryClient, detail: PlanDetail): void {
  client.setQueryData(queryKeys.plan(detail.id), detail)
  const planInputs = { queryKey: queryKeys.plans, predicate: (q: { queryKey: readonly unknown[] }) => isPlanInputKey(q.queryKey) }
  void client.cancelQueries(planInputs)
  void client.invalidateQueries({ ...planInputs, refetchType: 'none' })
  // Записи заявок (`['requests', 'item', id]`) вложены в `queryKeys.requests` — отдельной инвалидации не нужно.
  void client.invalidateQueries({ queryKey: queryKeys.requests })
  void client.invalidateQueries({
    queryKey: queryKeys.plans,
    predicate: (q) => !isPlanInputKey(q.queryKey) && !(q.queryKey[1] === 'item' && q.queryKey[2] === detail.id),
  })
}

/** «Подтвердить план». Повтор с тем же ключом и содержимым возвращает тот же план (§15.6). */
export function useConfirmPlan() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: PlanConfirm) => api.post('/api/plans', { body }),
    onSuccess: (detail) => settlePlan(client, detail),
  })
}

/** «Отменить план»: заявки возвращаются в очередь. */
export function useCancelPlan(planId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => api.post('/api/plans/{plan_id}/cancel', { params: { plan_id: planId } }),
    onSuccess: (detail) => settlePlan(client, detail),
  })
}
