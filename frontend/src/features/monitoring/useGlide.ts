/**
 * Хук плавной доводки маркера к последнему полученному положению (см. interpolation.ts).
 *
 * - Новый образец: движение начинается от того, что показано сейчас (даже посреди прошлой доводки).
 * - `snapKey` сменился (потеря или восстановление связи, повторный запуск, другая симуляция) — маркер
 *   переставляется сразу: это не непрерывное движение.
 * - `prefers-reduced-motion` — без анимации.
 * - Кадры — не чаще ~30 в секунду: каждый кадр перерисовывает сцену карты.
 */
import { useEffect, useRef, useState } from 'react'
import type { LngLat } from '@/features/map/geometry'
import { glideDuration, interpolateSample, sameSample, type MotionSample } from './interpolation'

const FRAME_MS = 33

export function useGlide(target: MotionSample | null, line: readonly LngLat[], options: { snapKey: string; reduced: boolean }): LngLat | null {
  const [shown, setShown] = useState<LngLat | null>(target?.position ?? null)
  const motion = useRef<{ from: MotionSample; to: MotionSample; start: number; duration: number } | null>(null)
  const lastArrival = useRef<number | null>(null)
  const lastKey = useRef(options.snapKey)
  const lastTarget = useRef<MotionSample | null>(null)
  const raf = useRef<number | null>(null)
  const lineRef = useRef(line)
  lineRef.current = line

  useEffect(() => {
    if (sameSample(lastTarget.current, target)) {
      lastKey.current = options.snapKey
      return
    }
    lastTarget.current = target
    const now = performance.now()
    const prevArrival = lastArrival.current
    lastArrival.current = now
    if (raf.current !== null) cancelAnimationFrame(raf.current)
    raf.current = null

    const snap = target === null || options.reduced || lastKey.current !== options.snapKey || motion.current === null
    lastKey.current = options.snapKey
    if (snap) {
      motion.current = target ? { from: target, to: target, start: now, duration: 0 } : null
      setShown(target?.position ?? null)
      return
    }

    const m = motion.current!
    const k = m.duration > 0 ? (now - m.start) / m.duration : 1
    const from = interpolateSample(m.from, m.to, k, lineRef.current)
    const duration = glideDuration(prevArrival, now)
    motion.current = { from, to: target, start: now, duration }

    let lastFrame = 0
    const tick = (ts: number) => {
      const cur = motion.current
      if (!cur) return
      const t = (ts - cur.start) / cur.duration
      if (t >= 1) {
        setShown(cur.to.position)
        raf.current = null
        return
      }
      if (ts - lastFrame >= FRAME_MS) {
        lastFrame = ts
        setShown(interpolateSample(cur.from, cur.to, t, lineRef.current).position)
      }
      raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
  }, [target, options.reduced, options.snapKey])

  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current)
    },
    [],
  )

  return shown
}
