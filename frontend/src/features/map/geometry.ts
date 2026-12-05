/**
 * Геометрия для ИЗОБРАЖЕНИЯ маршрута (ARCHITECTURE §13.4): нарезка ломаной по доле пути для прорисовки,
 * точка на доле пути для маркера, рамка и азимут для камеры.
 *
 * Это не расчёт: длина маршрута для интерфейса всегда берётся из API (`distance_m`).
 * Здесь длины звеньев нужны только чтобы линия прорастала равномерно; используется
 * равнопромежуточное приближение (долгота сжата на cos широты) — для доли пути этого достаточно.
 */
export type LngLat = [number, number]

const DEG = Math.PI / 180

function segmentLength(a: LngLat, b: LngLat): number {
  const cosLat = Math.cos(((a[1] + b[1]) / 2) * DEG)
  const dx = (b[0] - a[0]) * cosLat
  const dy = b[1] - a[1]
  return Math.hypot(dx, dy)
}

/** Накопленные длины по вершинам (в условных единицах). `cumulative[0] = 0`. */
export function cumulativeLengths(coords: readonly LngLat[]): number[] {
  const out = [0]
  for (let i = 1; i < coords.length; i++) out.push(out[i - 1]! + segmentLength(coords[i - 1]!, coords[i]!))
  return out
}

const clamp01 = (t: number) => (Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0)

function lerp(a: LngLat, b: LngLat, t: number): LngLat {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/** Где на ломаной лежит доля пути: индекс звена и доля внутри него. */
function locate(coords: readonly LngLat[], fraction: number, cum: number[]): { index: number; t: number } {
  const total = cum[cum.length - 1]!
  const target = clamp01(fraction) * total
  for (let i = 1; i < coords.length; i++) {
    if (cum[i]! >= target) {
      const seg = cum[i]! - cum[i - 1]!
      return { index: i - 1, t: seg > 0 ? (target - cum[i - 1]!) / seg : 1 }
    }
  }
  return { index: Math.max(0, coords.length - 2), t: 1 }
}

/**
 * Часть ломаной от начала до доли пути `fraction` (0…1), по длине.
 * 0 → пустой массив (рисовать нечего); 1 → вся линия. Вершины до точки разреза сохраняются как есть.
 */
export function sliceLineByFraction(coords: readonly LngLat[], fraction: number): LngLat[] {
  const f = clamp01(fraction)
  if (coords.length < 2 || f <= 0) return []
  if (f >= 1) return coords.map((c) => [c[0], c[1]] as LngLat)
  const cum = cumulativeLengths(coords)
  if (cum[cum.length - 1]! === 0) return []
  const { index, t } = locate(coords, f, cum)
  const head = coords.slice(0, index + 1).map((c) => [c[0], c[1]] as LngLat)
  head.push(lerp(coords[index]!, coords[index + 1]!, t))
  return head
}

/** Точка на ломаной на доле пути `fraction` (0…1). Пустая линия → `null`. */
export function pointAtFraction(coords: readonly LngLat[], fraction: number): LngLat | null {
  if (coords.length === 0) return null
  if (coords.length === 1) return [coords[0]![0], coords[0]![1]]
  const cum = cumulativeLengths(coords)
  if (cum[cum.length - 1]! === 0) return [coords[0]![0], coords[0]![1]]
  const { index, t } = locate(coords, fraction, cum)
  return lerp(coords[index]!, coords[index + 1]!, t)
}

/** Рамка точек: [[запад, юг], [восток, север]]. Пусто → `null`. */
export function boundsOf(coords: readonly LngLat[]): [LngLat, LngLat] | null {
  if (coords.length === 0) return null
  let w = Infinity
  let s = Infinity
  let e = -Infinity
  let n = -Infinity
  for (const [x, y] of coords) {
    w = Math.min(w, x)
    e = Math.max(e, x)
    s = Math.min(s, y)
    n = Math.max(n, y)
  }
  return [
    [w, s],
    [e, n],
  ]
}

/**
 * Азимут от первой точки к последней, градусы 0…360 (0 — север, по часовой).
 * Камера поворачивается на него, чтобы маршрут уходил «вглубь» экрана (DESIGN §4.1).
 */
export function bearingOf(coords: readonly LngLat[]): number {
  if (coords.length < 2) return 0
  const [lon1, lat1] = coords[0]!
  const [lon2, lat2] = coords[coords.length - 1]!
  const φ1 = lat1 * DEG
  const φ2 = lat2 * DEG
  const Δλ = (lon2 - lon1) * DEG
  const y = Math.sin(Δλ) * Math.cos(φ2)
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)
  const deg = Math.atan2(y, x) / DEG
  return (deg + 360) % 360
}

/** Азимут отрезка a → b, градусы 0…360 (0 — север, по часовой). */
function segmentBearing(a: LngLat, b: LngLat): number {
  return bearingOf([a, b])
}

/**
 * Курс транспорта в точке `at` на ломаной: азимут ближайшего к точке звена, градусы 0…360.
 * Нужен только для поворота модели на карте. Пустая или вырожденная линия — `null`.
 */
export function headingAt(coords: readonly LngLat[], at: LngLat): number | null {
  let best: { d: number; i: number } | null = null
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]!
    const b = coords[i]!
    if (a[0] === b[0] && a[1] === b[1]) continue
    const cosLat = Math.cos(a[1] * DEG)
    const ax = a[0] * cosLat
    const bx = b[0] * cosLat
    const px = at[0] * cosLat
    const dx = bx - ax
    const dy = b[1] - a[1]
    const t = clamp01(((px - ax) * dx + (at[1] - a[1]) * dy) / (dx * dx + dy * dy))
    const d = Math.hypot(ax + dx * t - px, a[1] + dy * t - at[1])
    if (!best || d < best.d - 1e-12) best = { d, i }
  }
  return best ? segmentBearing(coords[best.i - 1]!, coords[best.i]!) : null
}

/** Курс на доле пути `fraction` (прорисовка маршрута). */
export function headingAtFraction(coords: readonly LngLat[], fraction: number): number | null {
  if (coords.length < 2) return null
  const { index } = locate(coords, fraction, cumulativeLengths(coords))
  // Вырожденное звено (повтор вершины) — берём ближайшее настоящее: сначала назад, потом вперёд.
  const start = Math.min(index, coords.length - 2)
  const order = [...Array.from({ length: start + 1 }, (_, k) => start - k), ...Array.from({ length: coords.length - 2 - start }, (_, k) => start + 1 + k)]
  for (const i of order) {
    const a = coords[i]!
    const b = coords[i + 1]!
    if (a[0] !== b[0] || a[1] !== b[1]) return segmentBearing(a, b)
  }
  return null
}
