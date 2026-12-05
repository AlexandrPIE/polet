/**
 * Запросы мониторинга (ARCHITECTURE §10, §12, §15.7): симуляция рейса расчёта или плана.
 *
 * - `GET /simulations/{id}` продвигает состояние на сервере; опрос раз в секунду, пока статус `running`
 *   (и в фоне: вкладка может быть не на переднем плане во время показа).
 * - Ответ любого управления — тот же `SimulationView`: кладём его в кэш, предварительно отменив
 *   идущий опрос, чтобы старый ответ не перезаписал новое состояние.
 * - Симуляция плана меняет состояния заявок (§15.7): после запуска, повторного запуска и смены связи
 *   перечитываются очередь и планы. Изменение `requests` в ответе опроса отслеживает экран мониторинга.
 */
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import { queryKeys } from '@/api/queries'

export type SimulationView = Schema<'SimulationView'>
export type SimStatus = SimulationView['status']
export type Speedup = SimulationView['clock']['speedup']
export type SimEvent = Schema<'SimEvent'>
export type Telemetry = Schema<'Telemetry'>
export type PlannedPosition = Schema<'PlannedPosition'>
export type FlightStatus = Telemetry['flight_status']
export type PhaseKind = NonNullable<Telemetry['phase']>
export type LinkState = SimulationView['link']['state']
export type SimRequestState = Schema<'SimulationRequestState'>

/** Ускорения по контракту (ARCHITECTURE §10): ×120 — по умолчанию. */
export const SPEEDUPS: readonly Speedup[] = [30, 60, 120, 300]
export const DEFAULT_SPEEDUP: Speedup = 120
export const POLL_MS = 1000

export const simulationKey = (id: string) => ['simulations', 'item', id] as const

export function simulationQuery(id: string) {
  return queryOptions({
    queryKey: simulationKey(id),
    queryFn: ({ signal }) => api.get('/api/simulations/{simulation_id}', { params: { simulation_id: id }, signal }),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? POLL_MS : false),
    refetchIntervalInBackground: true,
    retry: 1,
  })
}

/** Симуляция по id; `null` — запроса нет. */
export function useSimulation(id: string | null) {
  return useQuery({ ...simulationQuery(id ?? ''), enabled: Boolean(id) })
}

/** Перечитать то, что меняет симуляция плана: очередь заявок и планы (журнал, карточка плана). */
export function invalidatePlanSide(client: QueryClient): Promise<unknown> {
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.requests }),
    client.invalidateQueries({ queryKey: queryKeys.plans }),
  ])
}

async function putView(client: QueryClient, view: SimulationView): Promise<void> {
  await client.cancelQueries({ queryKey: simulationKey(view.id) })
  client.setQueryData(simulationKey(view.id), view)
}

// ── Управление ───────────────────────────────────────────────────────────

export type SimControl =
  | { kind: 'start'; speedup?: Speedup }
  | { kind: 'pause' }
  | { kind: 'resume'; speedup?: Speedup }
  | { kind: 'restart'; speedup?: Speedup }
  /** Сменить ускорение идущей симуляции: пауза и продолжение с новым ускорением (в журнале — два события). */
  | { kind: 'speedup'; speedup: Speedup }
  | { kind: 'connection'; state: LinkState }

/**
 * Смена ускорения на ходу: пауза прошла, продолжение — нет. На сервере симуляция стоит на паузе, поэтому
 * в кэш кладётся ответ паузы (экран покажет «Пауза» и «Продолжить»), а ошибка показывается пользователю.
 */
export class SpeedupResumeError extends Error {
  readonly paused: SimulationView
  readonly speedup: Speedup
  constructor(paused: SimulationView, speedup: Speedup, cause: unknown) {
    const reason = cause instanceof Error && cause.message ? cause.message : 'нет ответа сервера'
    super(`Симуляция на паузе: продолжить с ускорением ×${speedup} не удалось (${reason}). Нажмите «Продолжить».`, { cause })
    this.name = 'SpeedupResumeError'
    this.paused = paused
    this.speedup = speedup
  }
}

export async function sendControl(id: string, control: SimControl): Promise<SimulationView> {
  const params = { simulation_id: id }
  switch (control.kind) {
    case 'start':
      return api.post('/api/simulations/{simulation_id}/start', { params, body: control.speedup ? { speedup: control.speedup } : null })
    case 'pause':
      return api.post('/api/simulations/{simulation_id}/pause', { params })
    case 'resume':
      return api.post('/api/simulations/{simulation_id}/resume', { params, body: control.speedup ? { speedup: control.speedup } : null })
    case 'restart':
      return api.post('/api/simulations/{simulation_id}/restart', { params, body: control.speedup ? { speedup: control.speedup } : null })
    case 'speedup': {
      const paused = await api.post('/api/simulations/{simulation_id}/pause', { params })
      // Симуляция успела завершиться — продолжать нечего.
      if (paused.status !== 'paused') return paused
      try {
        return await api.post('/api/simulations/{simulation_id}/resume', { params, body: { speedup: control.speedup } })
      } catch (e) {
        throw new SpeedupResumeError(paused, control.speedup, e)
      }
    }
    case 'connection':
      return api.post('/api/simulations/{simulation_id}/connection', { params, body: { state: control.state } })
  }
}

/** Ответ управления — в кэш; для симуляции плана перечитываются очередь и планы. */
export function simulationControlOptions(client: QueryClient, id: string | null, options: { isPlan: boolean }) {
  return {
    mutationFn: (control: SimControl) => {
      if (!id) throw new Error('Симуляция не выбрана')
      return sendControl(id, control)
    },
    onSuccess: async (view: SimulationView, control: SimControl) => {
      await putView(client, view)
      if (options.isPlan && control.kind !== 'pause') await invalidatePlanSide(client)
    },
    // Пауза прошла, продолжение нет: в кэше — пауза, иначе экран считал бы, что симуляция идёт.
    onError: async (error: unknown) => {
      if (error instanceof SpeedupResumeError) await putView(client, error.paused)
    },
  }
}

export function useSimulationControl(id: string | null, options: { isPlan: boolean }) {
  const client = useQueryClient()
  return useMutation(simulationControlOptions(client, id, options))
}

// ── Создание ─────────────────────────────────────────────────────────────

/** Создать симуляцию расчёта и сразу запустить её. 409 — дрон не проходит проверку или расчёт устарел. */
export function useStartOrderSimulation(orderId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ scenarioId, speedup }: { scenarioId: string; speedup: Speedup }) => {
      const created = await api.post('/api/orders/{order_id}/simulation', {
        params: { order_id: orderId },
        body: { scenario_id: scenarioId, speedup },
      })
      return created.status === 'created' ? sendControl(created.id, { kind: 'start', speedup }) : created
    },
    onSuccess: async (view) => {
      await putView(client, view)
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.order(orderId) }),
        client.invalidateQueries({ queryKey: queryKeys.orders, exact: true }),
      ])
    },
  })
}

/**
 * Создать (или получить уже созданную — 200) симуляцию плана и запустить её, если она ещё не запускалась.
 */
export function useStartPlanSimulation(planId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ speedup }: { speedup: Speedup }) => {
      const created = await api.post('/api/plans/{plan_id}/simulation', { params: { plan_id: planId }, body: { speedup } })
      return created.status === 'created' ? sendControl(created.id, { kind: 'start', speedup }) : created
    },
    onSuccess: async (view) => {
      await putView(client, view)
      await Promise.all([client.invalidateQueries({ queryKey: queryKeys.plan(planId) }), invalidatePlanSide(client)])
    },
  })
}
