import { useEffect, useRef } from 'react'

/**
 * Escape закрывает лист по центру экрана. Открытый список или подсказка Radix забирают Escape себе
 * (`defaultPrevented`) — тогда лист не закрывается.
 */
export function useEscapeClose(close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
}
