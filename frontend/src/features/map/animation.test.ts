import { describe, expect, it } from 'vitest'
import { playRouteAnimation, routeAnimationKey, shouldAnimate, type AnimationKeyInput } from './animation'

const base: AnimationKeyInput = { originId: 'base', destinationId: 'pad-north', mode: 'drone', geometry: 'ready' }

describe('ключ анимации маршрута (§13.4)', () => {
  it('состоит из пунктов, транспорта и готовности геометрии', () => {
    expect(routeAnimationKey(base)).toBe('base|pad-north|drone|ready')
  })

  it('нет маршрута — нет ключа', () => {
    expect(routeAnimationKey({ ...base, originId: null })).toBeNull()
    expect(routeAnimationKey({ ...base, destinationId: undefined })).toBeNull()
    expect(routeAnimationKey({ ...base, destinationId: 'base' })).toBeNull()
    expect(routeAnimationKey({ ...base, mode: null })).toBeNull()
  })

  it('смена транспорта и пункта меняет ключ, готовность — тоже', () => {
    const k = routeAnimationKey(base)
    expect(routeAnimationKey({ ...base, mode: 'helicopter' })).not.toBe(k)
    expect(routeAnimationKey({ ...base, destinationId: 'pad-east' })).not.toBe(k)
    expect(routeAnimationKey({ ...base, geometry: 'pending' })).not.toBe(k)
  })

  it('анимация — один раз на смену ключа и только с готовой геометрией', () => {
    const drone = routeAnimationKey(base)
    // Первый показ маршрута
    expect(shouldAnimate(null, drone)).toBe(true)
    // Тот же ключ (изменили вес, ставку, обратный груз) — линия стоит
    expect(shouldAnimate(drone, routeAnimationKey({ ...base }))).toBe(false)
    // Автомобиль: сначала ждём дорогу — не рисуем; пришла геометрия — рисуем один раз
    const carPending = routeAnimationKey({ ...base, mode: 'car', geometry: 'pending' })
    const carReady = routeAnimationKey({ ...base, mode: 'car', geometry: 'ready' })
    expect(shouldAnimate(drone, carPending)).toBe(false)
    expect(shouldAnimate(carPending, carReady)).toBe(true)
    expect(shouldAnimate(carReady, carReady)).toBe(false)
    // Дороги нет — рисовать нечего
    expect(shouldAnimate(carPending, routeAnimationKey({ ...base, mode: 'car', geometry: 'none' }))).toBe(false)
    // Маршрут снят
    expect(shouldAnimate(drone, null)).toBe(false)
  })

  it('последовательность: смена транспорта перестраивает линию, setDraft({forward}) — нет', () => {
    let prev: string | null = null
    let plays = 0
    const apply = (input: AnimationKeyInput) => {
      const next = routeAnimationKey(input)
      if (shouldAnimate(prev, next)) plays++
      prev = next
    }
    apply(base)
    apply(base) // изменение груза
    apply(base) // выбор обратной заявки
    expect(plays).toBe(1)
    apply({ ...base, mode: 'helicopter' })
    expect(plays).toBe(2)
    apply({ ...base, mode: 'helicopter' })
    expect(plays).toBe(2)
  })
})

describe('прорисовка по кадрам', () => {
  function fakeRaf() {
    const queue: ((now: number) => void)[] = []
    return {
      raf: (cb: (now: number) => void) => queue.push(cb),
      caf: () => {},
      step(now: number) {
        const cb = queue.shift()
        cb?.(now)
      },
      get pending() {
        return queue.length
      },
    }
  }

  it('доли растут от 0 до 1 за заданное время, конец — ровно 1', () => {
    const r = fakeRaf()
    const frames: number[] = []
    let done = false
    playRouteAnimation(2000, (f) => frames.push(f), () => (done = true), r.raf, r.caf)
    r.step(0)
    r.step(1000)
    r.step(2100)
    expect(frames[0]).toBe(0)
    expect(frames.at(-1)).toBe(1)
    for (let i = 1; i < frames.length; i++) expect(frames[i]!).toBeGreaterThanOrEqual(frames[i - 1]!)
    expect(done).toBe(true)
    expect(r.pending).toBe(0)
  })

  it('без движения (prefers-reduced-motion) — сразу конечное состояние', () => {
    const frames: number[] = []
    playRouteAnimation(0, (f) => frames.push(f))
    expect(frames).toEqual([1])
  })

  it('отмена останавливает кадры', () => {
    const r = fakeRaf()
    const frames: number[] = []
    const a = playRouteAnimation(2000, (f) => frames.push(f), undefined, r.raf, r.caf)
    r.step(0)
    a.cancel()
    r.step(500)
    expect(frames.every((f) => f < 1)).toBe(true)
  })
})
