import { describe, expect, it } from 'vitest'
import type { LngLat } from '@/features/map/geometry'
import { DEFAULT_GLIDE_MS, effectiveFraction, glideDuration, interpolateSample, MAX_GLIDE_MS, MIN_GLIDE_MS, sameSample } from './interpolation'

// Ломаная с изгибом (как дорога): на восток, затем на север.
const ROAD: LngLat[] = [
  [111.0, 60.0],
  [111.2, 60.0],
  [111.2, 60.1],
]

describe('effectiveFraction', () => {
  it('берёт долю пути из ответа и ограничивает её 0…1', () => {
    expect(effectiveFraction({ position: [111.1, 60], fraction: 0.4 }, ROAD)).toBe(0.4)
    expect(effectiveFraction({ position: [111.1, 60], fraction: 1.2 }, ROAD)).toBe(1)
  })

  it('стоящий в начале или в конце линии транспорт — доля 0 или 1', () => {
    expect(effectiveFraction({ position: [111.0, 60.0], fraction: null }, ROAD)).toBe(0)
    expect(effectiveFraction({ position: [111.2, 60.1], fraction: null }, ROAD)).toBe(1)
  })

  it('точка вне концов линии без доли — неизвестно', () => {
    expect(effectiveFraction({ position: [110.5, 59.5], fraction: null }, ROAD)).toBeNull()
  })
})

describe('interpolateSample', () => {
  const from = { position: [111.0, 60.0] as LngLat, fraction: 0 }
  const to = { position: [111.2, 60.1] as LngLat, fraction: 1 }

  it('на концах — ровно полученные положения', () => {
    expect(interpolateSample(from, to, 0, ROAD)).toEqual(from)
    expect(interpolateSample(from, to, 1, ROAD)).toEqual(to)
    expect(interpolateSample(from, to, 5, ROAD)).toEqual(to)
  })

  it('идёт вдоль линии маршрута, а не напрямую', () => {
    const mid = interpolateSample(from, to, 0.5, ROAD)
    // Середина пути по длине лежит на изгибе дороги или рядом, а не на прямой между концами.
    const onChord: LngLat = [111.1, 60.05]
    expect(Math.hypot(mid.position[0] - onChord[0], mid.position[1] - onChord[1])).toBeGreaterThan(0.01)
    expect(mid.fraction).toBeCloseTo(0.5, 6)
  })

  it('поправка к линии убывает к концу: конечная точка совпадает даже при сдвиге от линии', () => {
    const shifted = { position: [111.2001, 60.0999] as LngLat, fraction: 1 }
    const near1 = interpolateSample(from, shifted, 0.999, ROAD)
    expect(near1.position[0]).toBeCloseTo(111.2001, 3)
    expect(near1.position[1]).toBeCloseTo(60.0999, 3)
  })

  it('без доли пути — прямая между положениями', () => {
    const a = { position: [110.0, 59.0] as LngLat, fraction: null }
    const b = { position: [110.2, 59.2] as LngLat, fraction: null }
    const mid = interpolateSample(a, b, 0.5, ROAD)
    expect(mid.position[0]).toBeCloseTo(110.1, 9)
    expect(mid.position[1]).toBeCloseTo(59.1, 9)
    expect(mid.fraction).toBeNull()
  })

  it('обратное плечо: доля убывает', () => {
    const back = interpolateSample({ position: [111.2, 60.1], fraction: 1 }, { position: [111.0, 60.0], fraction: 0 }, 0.25, ROAD)
    expect(back.fraction).toBeCloseTo(0.75, 6)
  })
})

describe('glideDuration', () => {
  it('первый ответ — значение по умолчанию', () => {
    expect(glideDuration(null, 1000)).toBe(DEFAULT_GLIDE_MS)
  })
  it('промежуток между ответами в пределах', () => {
    expect(glideDuration(1000, 2000)).toBe(1000)
    expect(glideDuration(1000, 1010)).toBe(MIN_GLIDE_MS)
    expect(glideDuration(1000, 9000)).toBe(MAX_GLIDE_MS)
  })
})

describe('sameSample', () => {
  it('сравнивает значения, а не ссылки', () => {
    expect(sameSample({ position: [1, 2], fraction: 0.5 }, { position: [1, 2], fraction: 0.5 })).toBe(true)
    expect(sameSample({ position: [1, 2], fraction: 0.5 }, { position: [1, 2.1], fraction: 0.5 })).toBe(false)
    expect(sameSample(null, null)).toBe(true)
    expect(sameSample(null, { position: [1, 2], fraction: null })).toBe(false)
  })
})
