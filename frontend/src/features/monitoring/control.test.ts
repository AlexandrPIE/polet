import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, NETWORK_ERROR_MESSAGE } from '@/api/client'

const post = vi.fn()
vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, api: { ...actual.api, post: (...args: unknown[]) => post(...args) } }
})

const { sendControl, simulationControlOptions, simulationKey, SpeedupResumeError } = await import('./api')
type SimulationView = import('./api').SimulationView

const view = (status: string, speedup: number) => ({ id: 'sim-1', status, clock: { speedup } }) as unknown as SimulationView
const networkError = new ApiError({ status: 0, code: 'network', message: NETWORK_ERROR_MESSAGE })

describe('смена ускорения на ходу', () => {
  beforeEach(() => post.mockReset())

  it('пауза и продолжение: ответ продолжения', async () => {
    post.mockResolvedValueOnce(view('paused', 60)).mockResolvedValueOnce(view('running', 120))
    await expect(sendControl('sim-1', { kind: 'speedup', speedup: 120 })).resolves.toEqual(view('running', 120))
    expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/simulations/{simulation_id}/pause', '/api/simulations/{simulation_id}/resume'])
  })

  it('продолжение упало: ошибка несёт ответ паузы', async () => {
    post.mockResolvedValueOnce(view('paused', 60)).mockRejectedValueOnce(networkError)
    const error = await sendControl('sim-1', { kind: 'speedup', speedup: 120 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SpeedupResumeError)
    expect((error as InstanceType<typeof SpeedupResumeError>).paused).toEqual(view('paused', 60))
    expect((error as Error).message).toBe(
      `Симуляция на паузе: продолжить с ускорением ×120 не удалось (${NETWORK_ERROR_MESSAGE}). Нажмите «Продолжить».`,
    )
  })

  it('пауза упала: обычная ошибка, кэш не трогаем', async () => {
    post.mockRejectedValueOnce(networkError)
    await expect(sendControl('sim-1', { kind: 'speedup', speedup: 120 })).rejects.toBe(networkError)
  })

  it('в кэше — ответ паузы, ошибка остаётся у мутации (экран покажет «Пауза» и «Продолжить»)', async () => {
    const client = new QueryClient()
    client.setQueryData(simulationKey('sim-1'), view('running', 60))
    post.mockResolvedValueOnce(view('paused', 60)).mockRejectedValueOnce(networkError)
    const observer = new MutationObserver(client, simulationControlOptions(client, 'sim-1', { isPlan: false }))
    await observer.mutate({ kind: 'speedup', speedup: 120 }).catch(() => undefined)
    expect(client.getQueryData(simulationKey('sim-1'))).toEqual(view('paused', 60))
    expect(observer.getCurrentResult().error).toBeInstanceOf(SpeedupResumeError)
    client.clear()
  })
})
