import { useSyncExternalStore } from 'react'

/**
 * prefers-reduced-motion (DESIGN §8, ARCHITECTURE §13.4).
 * CSS-переходы гасятся токенами (tokens.css обнуляет --dur*), а JS-анимации
 * (камера карты, прорисовка маршрута) спрашивают здесь.
 */
const QUERY = '(prefers-reduced-motion: reduce)'

function mql(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null
}

export function prefersReducedMotion(): boolean {
  return mql()?.matches ?? false
}

function subscribe(cb: () => void): () => void {
  const m = mql()
  if (!m) return () => {}
  m.addEventListener('change', cb)
  return () => m.removeEventListener('change', cb)
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false)
}

/** Длительность анимации с учётом prefers-reduced-motion: 0, если движение нужно убрать. */
export function motionDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms
}

/** Значения токенов --dur* в миллисекундах, для JS. Совпадают с tokens.css. */
export const DURATION = { fast: 120, base: 240, camera: 1200, route: 2000 } as const
