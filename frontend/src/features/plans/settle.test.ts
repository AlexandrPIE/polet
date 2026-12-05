import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryKeys } from '@/api/queries'
import { isPlanInputKey, planKeys, settlePlan } from './api'
import type { PlanDetail, PlanSelection, ScenarioParams } from './selection'

const detail = { id: 7, forward: { id: 101 }, return_request: { id: 102 } } as unknown as PlanDetail
const selection = { forward: { id: 101, version: 3 } } as unknown as PlanSelection
const scenario = { drone_id: 'drone-5' } as unknown as ScenarioParams

/** Активный запрос (как смонтированный `useQuery`): ключ и счётчик вызовов `queryFn`. */
function active(client: QueryClient, queryKey: readonly unknown[]) {
  const fn = vi.fn(async () => ({ ok: true }))
  const observer = new QueryObserver(client, { queryKey, queryFn: fn, staleTime: 10_000, retry: 0 })
  const unsubscribe = observer.subscribe(() => undefined)
  return { fn, unsubscribe }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('settlePlan: после подтверждения нет лишних запросов', () => {
  let client = new QueryClient()
  afterEach(() => client.clear())

  it('ключи кандидатов и предпросмотра распознаются', () => {
    expect(isPlanInputKey(planKeys.preview(selection))).toBe(true)
    expect(isPlanInputKey(planKeys.candidates(101, 3, 'drone', null, scenario))).toBe(true)
    expect(isPlanInputKey(queryKeys.plan(7))).toBe(false)
    expect(isPlanInputKey([...queryKeys.plans, 'list'])).toBe(false)
  })

  it('предпросмотр и кандидаты не перечитываются, но помечены устаревшими; списки перечитываются', async () => {
    client = new QueryClient()
    const preview = active(client, planKeys.preview(selection))
    const candidates = active(client, planKeys.candidates(101, 3, 'drone', null, scenario))
    const list = active(client, [...queryKeys.plans, 'list'])
    const queue = active(client, [...queryKeys.requests, 'queue', {}])
    await flush()
    for (const q of [preview, candidates, list, queue]) expect(q.fn).toHaveBeenCalledTimes(1)

    settlePlan(client, detail)
    await flush()

    expect(preview.fn).toHaveBeenCalledTimes(1)
    expect(candidates.fn).toHaveBeenCalledTimes(1)
    expect(list.fn).toHaveBeenCalledTimes(2)
    expect(queue.fn).toHaveBeenCalledTimes(2)
    expect(client.getQueryState(planKeys.preview(selection))?.isInvalidated).toBe(true)
    expect(client.getQueryState(planKeys.candidates(101, 3, 'drone', null, scenario))?.isInvalidated).toBe(true)
    expect(client.getQueryData(queryKeys.plan(7))).toBe(detail)
    for (const q of [preview, candidates, list, queue]) q.unsubscribe()
  })

  it('после отмены экран плана при следующем входе перечитывает кандидатов и предпросмотр', async () => {
    client = new QueryClient()
    const first = active(client, planKeys.candidates(101, 3, 'drone', null, scenario))
    await flush()
    first.unsubscribe()

    settlePlan(client, detail)
    await flush()
    expect(first.fn).toHaveBeenCalledTimes(1)

    // Новый вход на экран: запись устарела — запрос уходит.
    const again = active(client, planKeys.candidates(101, 3, 'drone', null, scenario))
    await flush()
    expect(again.fn).toHaveBeenCalledTimes(1)
    again.unsubscribe()
  })
})
