/**
 * Анимация прорисовки маршрута (ARCHITECTURE §13.4).
 *
 * Ключ анимации: `origin|destination|mode|готовность геометрии`. Анимация проигрывается ОДИН раз
 * при смене ключа на ключ с готовой геометрией. Изменение груза, тарифов, ставки, выбор или снятие
 * обратной заявки ключ не меняют — линия стоит. Смена транспорта меняет ключ: линия перестраивается
 * и прорастает заново. Повторный рендер с тем же ключом анимацию не запускает.
 */
import type { Mode } from '@/shared/ui'

/** Готовность геометрии текущего маршрута: ждём ответ · есть линия · линии нет (дороги нет, ошибка). */
export type GeometryReadiness = 'pending' | 'ready' | 'none'

export interface AnimationKeyInput {
  originId: string | null | undefined
  destinationId: string | null | undefined
  mode: Mode | null | undefined
  geometry: GeometryReadiness
}

/** Ключ анимации; `null` — маршрута нет (пункты не выбраны или совпадают). */
export function routeAnimationKey({ originId, destinationId, mode, geometry }: AnimationKeyInput): string | null {
  if (!originId || !destinationId || !mode || originId === destinationId) return null
  return `${originId}|${destinationId}|${mode}|${geometry}`
}

/** Запускать ли прорисовку: ключ сменился и геометрия готова. */
export function shouldAnimate(previousKey: string | null, nextKey: string | null): boolean {
  return nextKey !== null && nextKey !== previousKey && nextKey.endsWith('|ready')
}

/** Плавное начало и конец прорисовки (кривая --ease приближённо). */
export function easeRoute(t: number): number {
  const x = Math.min(1, Math.max(0, t))
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2
}

export interface RouteAnimation {
  /** Остановить на текущем кадре (смена маршрута, размонтирование). */
  cancel: () => void
}

/**
 * Прорисовка по кадрам: `onFrame(доля пути 0…1)` на каждом `requestAnimationFrame`, затем `onFrame(1)`.
 * `durationMs = 0` (prefers-reduced-motion) — сразу конечное состояние, без кадров.
 */
export function playRouteAnimation(
  durationMs: number,
  onFrame: (fraction: number) => void,
  onDone?: () => void,
  raf: (cb: (now: number) => void) => number = (cb) => requestAnimationFrame(cb),
  caf: (id: number) => void = (id) => cancelAnimationFrame(id),
): RouteAnimation {
  if (durationMs <= 0) {
    onFrame(1)
    onDone?.()
    return { cancel: () => {} }
  }
  let start: number | null = null
  let id = 0
  let cancelled = false
  const tick = (now: number) => {
    if (cancelled) return
    if (start === null) start = now
    const t = (now - start) / durationMs
    if (t >= 1) {
      onFrame(1)
      onDone?.()
      return
    }
    onFrame(easeRoute(t))
    id = raf(tick)
  }
  onFrame(0)
  id = raf(tick)
  return {
    cancel: () => {
      cancelled = true
      caf(id)
    },
  }
}

// ── Своя геометрия (симуляция) ───────────────────────────────────────────

const CUSTOM = 'custom|'

/**
 * Ключ своей геометрии маршрута (линия симуляции). Ответы опроса присылают ту же линию новым объектом —
 * ключ при этом не меняется: транспорт, число вершин, первая, средняя и последняя вершины.
 */
export function customGeometryKey(mode: Mode, coords: readonly (readonly [number, number])[]): string | null {
  if (coords.length < 2) return null
  const at = (i: number) => coords[i]!.join(',')
  return `${CUSTOM}${mode}|${coords.length}|${at(0)}|${at(coords.length >> 1)}|${at(coords.length - 1)}`
}

/**
 * Вписывать ли свою геометрию в кадр: один раз на новую линию, как маршрут между пунктами при первом показе.
 * `fittedKey` — ключ последней вписанной своей линии; карта сбрасывает его, когда показывает другой маршрут
 * или снимает линию. Повторные ответы опроса с той же линией кадр не трогают — пользователь, сдвинувший карту,
 * остаётся там, где он её оставил.
 */
export function shouldFitCustom(nextKey: string | null, fittedKey: string | null): boolean {
  return nextKey !== null && nextKey.startsWith(CUSTOM) && nextKey !== fittedKey
}
