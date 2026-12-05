/**
 * Объявления для экранных дикторов (DESIGN §8): «Расчёт обновлён: рекомендуется дрон, 28 минут».
 * Живые области рендерит AppShell (<LiveRegions />); здесь — только запись текста.
 */
type Politeness = 'polite' | 'assertive'

const listeners = new Set<(message: string, politeness: Politeness) => void>()

export function announce(message: string, politeness: Politeness = 'polite'): void {
  for (const l of listeners) l(message, politeness)
}

export function onAnnounce(listener: (message: string, politeness: Politeness) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Фокус в поле ввода — горячие клавиши не перехватываем. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

/** Устройство без наведения (сенсорный экран): (hover: none). */
export function isHoverlessDevice(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(hover: none)').matches
    : false
}
