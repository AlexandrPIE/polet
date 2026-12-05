/**
 * Какая оценка DeepSeek показана на экране расчёта и к каким входам она относится.
 *
 * - `inputsKey` — содержимое входов, отправленных в запросе. Входы формы изменились — оценка «устарела»
 *   (показывается приглушённо, в сравнение не попадает), пока пользователь не запросит новую.
 * - Поздний ответ на прежний запрос не заменяет более новый: принимается только ответ последнего запроса
 *   (`ticket`).
 * - id оценки и ключ хранятся в sessionStorage — после перезагрузки страницы та же оценка читается с сервера.
 */
import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'

/** Ключ входов: JSON с упорядоченными ключами — порядок полей объекта не влияет. */
export function inputsKey(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    )
  }
  return value
}

export interface EstimateSlot {
  estimateId: string
  inputsKey: string
}

interface EstimateState {
  shown: EstimateSlot | null
  /** Использовать время и стоимость из оценки в сравнении транспорта. */
  useInComparison: boolean
  /** Номер последнего отправленного запроса (не сохраняется). */
  ticket: number
  begin: () => number
  /** Ответ на запрос `ticket`; `false` — ответ опоздал и отброшен. */
  accept: (ticket: number, slot: EstimateSlot) => boolean
  setUseInComparison: (value: boolean) => void
  clear: () => void
}

function memoryStorage(): StateStorage {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }
}

export const useEstimateStore = create<EstimateState>()(
  persist(
    (set, get) => ({
      shown: null,
      useInComparison: false,
      ticket: 0,
      begin: () => {
        const next = get().ticket + 1
        set({ ticket: next })
        return next
      },
      accept: (ticket, slot) => {
        if (ticket !== get().ticket) return false
        set({ shown: slot })
        return true
      },
      setUseInComparison: (useInComparison) => set({ useInComparison }),
      clear: () => set({ shown: null, useInComparison: false }),
    }),
    {
      name: 'pilot-deepseek-estimate',
      version: 1,
      storage: createJSONStorage(() =>
        typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : memoryStorage(),
      ),
      partialize: (s) => ({ shown: s.shown, useInComparison: s.useInComparison }),
    },
  ),
)
