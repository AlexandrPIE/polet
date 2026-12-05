import { beforeEach, describe, expect, it } from 'vitest'
import { inputsKey, useEstimateStore } from './estimateStore'

describe('оценка DeepSeek: устаревание и поздние ответы', () => {
  beforeEach(() => {
    useEstimateStore.setState({ shown: null, useInComparison: false, ticket: 0 })
  })

  it('ключ входов не зависит от порядка полей и меняется при смене маршрута', () => {
    const a = { origin_id: 'base', destination_id: 'kp-3', forward: { weight_kg: 4, units: 1 } }
    const b = { forward: { units: 1, weight_kg: 4 }, destination_id: 'kp-3', origin_id: 'base' }
    expect(inputsKey(a)).toBe(inputsKey(b))
    expect(inputsKey({ ...a, destination_id: 'kp-5' })).not.toBe(inputsKey(a))
  })

  it('ответ на прежний запрос не заменяет ответ на новый', () => {
    const s = useEstimateStore.getState()
    const old = s.begin()
    const fresh = useEstimateStore.getState().begin()
    expect(useEstimateStore.getState().accept(fresh, { estimateId: 'new', inputsKey: 'k2' })).toBe(true)
    expect(useEstimateStore.getState().accept(old, { estimateId: 'old', inputsKey: 'k1' })).toBe(false)
    expect(useEstimateStore.getState().shown).toEqual({ estimateId: 'new', inputsKey: 'k2' })
  })

  it('ответ последнего запроса принимается', () => {
    const t = useEstimateStore.getState().begin()
    expect(useEstimateStore.getState().accept(t, { estimateId: 'e1', inputsKey: 'k' })).toBe(true)
    expect(useEstimateStore.getState().shown?.estimateId).toBe('e1')
  })
})
