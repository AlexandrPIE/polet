/**
 * Плавное движение маркера между ответами сервера (ARCHITECTURE §10: «клиент плавно доводит маркер»).
 *
 * Это интерполяция ИЗОБРАЖЕНИЯ по двум уже полученным положениям, а не расчёт: маркер за время между
 * опросами проходит путь от показанного положения к последнему полученному. Если оба положения лежат
 * на линии маршрута, маркер идёт вдоль линии (дорога изгибается), иначе — по прямой.
 * Концы движения совпадают с полученными координатами точно: поправка за разницу между долей пути
 * сервера и равнопромежуточным приближением `pointAtFraction` плавно убывает к концу.
 */
import { pointAtFraction, type LngLat } from '@/features/map/geometry'

export interface MotionSample {
  position: LngLat
  /** Доля пути по линии маршрута от пункта отправления; `null` — вне движения (стоит в точке). */
  fraction: number | null
}

/** Положения считаются совпадающими, если ближе ~1 м. */
const SAME_DEG = 1e-5

function near(a: LngLat, b: LngLat): boolean {
  return Math.abs(a[0] - b[0]) < SAME_DEG && Math.abs(a[1] - b[1]) < SAME_DEG
}

/** Доля пути образца: из ответа, либо 0 / 1, если транспорт стоит в начале / конце линии. */
export function effectiveFraction(sample: MotionSample, line: readonly LngLat[]): number | null {
  if (sample.fraction !== null && Number.isFinite(sample.fraction)) return Math.min(1, Math.max(0, sample.fraction))
  if (line.length < 2) return null
  if (near(sample.position, line[0]!)) return 0
  if (near(sample.position, line[line.length - 1]!)) return 1
  return null
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** Положение между двумя образцами, `t` 0…1. `t = 0` → `from`, `t = 1` → `to` (точно). */
export function interpolateSample(from: MotionSample, to: MotionSample, t: number, line: readonly LngLat[]): MotionSample {
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 1))
  if (k >= 1) return to
  if (k <= 0) return from
  const f0 = effectiveFraction(from, line)
  const f1 = effectiveFraction(to, line)
  if (f0 !== null && f1 !== null && line.length >= 2) {
    const f = lerp(f0, f1, k)
    const onLine = pointAtFraction(line, f)!
    const a = pointAtFraction(line, f0)!
    const b = pointAtFraction(line, f1)!
    // Поправка: на концах — ровно полученные координаты.
    const dx = lerp(from.position[0] - a[0], to.position[0] - b[0], k)
    const dy = lerp(from.position[1] - a[1], to.position[1] - b[1], k)
    return { position: [onLine[0] + dx, onLine[1] + dy], fraction: f }
  }
  return {
    position: [lerp(from.position[0], to.position[0], k), lerp(from.position[1], to.position[1], k)],
    fraction: null,
  }
}

export const MIN_GLIDE_MS = 250
export const MAX_GLIDE_MS = 1500
export const DEFAULT_GLIDE_MS = 1000

/** Длительность доводки: промежуток между двумя последними ответами, в разумных пределах. */
export function glideDuration(previousArrivalMs: number | null, arrivalMs: number): number {
  if (previousArrivalMs === null) return DEFAULT_GLIDE_MS
  const gap = arrivalMs - previousArrivalMs
  if (!Number.isFinite(gap) || gap <= 0) return DEFAULT_GLIDE_MS
  return Math.min(MAX_GLIDE_MS, Math.max(MIN_GLIDE_MS, gap))
}

export function sameSample(a: MotionSample | null, b: MotionSample | null): boolean {
  if (a === null || b === null) return a === b
  return a.position[0] === b.position[0] && a.position[1] === b.position[1] && a.fraction === b.fraction
}
