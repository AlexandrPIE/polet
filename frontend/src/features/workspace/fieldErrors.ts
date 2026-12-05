/**
 * Реестр ошибок полей рабочего пространства (ARCHITECTURE §13.2 п. 1, 3; DESIGN §7 «Ошибка поля»).
 *
 * Поля расчёта живут в разных местах: левая панель (груз, срок), правая (ставка простоя, своя погода),
 * боковой лист тарифов. Каждое поле само разбирает свой текст и сообщает сюда, ошибочно ли оно сейчас.
 * Пока в реестре есть ошибка, предварительный расчёт не запрашивается, а «Рассчитать» не отправляет запрос:
 * ставит признак «показать все ошибки» и переводит фокус на первое ошибочное поле (в порядке документа),
 * при необходимости раскрыв свёрнутую панель.
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'
import { panelsActions, usePanels, type PanelSide } from './panels'

interface FieldEntry {
  error: string | null
  element: () => HTMLElement | null
}

interface FieldErrorsState {
  entries: Record<string, FieldEntry>
  /** Показать ошибки всех полей, даже нетронутых (после попытки расчёта). */
  revealed: boolean
}

export const useFieldErrors = create<FieldErrorsState>()(() => ({ entries: {}, revealed: false }))

function setEntry(key: string, entry: FieldEntry | null): void {
  const { entries } = useFieldErrors.getState()
  if (entry === null) {
    if (!(key in entries)) return
    const next = { ...entries }
    delete next[key]
    useFieldErrors.setState({ entries: next })
    return
  }
  const prev = entries[key]
  if (prev && prev.error === entry.error && prev.element === entry.element) return
  useFieldErrors.setState({ entries: { ...entries, [key]: entry } })
}

/**
 * Зарегистрировать поле: `key` — путь поля (`forward.weight_kg`), `error` — текущая ошибка (или `null`),
 * `element` — элемент для фокуса. Поле снимается с учёта при размонтировании.
 */
export function useRegisterField(key: string, error: string | null, element: () => HTMLElement | null): void {
  const ref = useRef(element)
  ref.current = element
  const stable = useRef(() => ref.current())
  useLayoutEffect(() => {
    setEntry(key, { error, element: stable.current })
  }, [key, error])
  useEffect(() => () => setEntry(key, null), [key])
}

/** Есть ли сейчас хотя бы одно ошибочное поле. */
export function useHasFieldErrors(): boolean {
  return useFieldErrors((s) => Object.values(s.entries).some((e) => e.error !== null))
}

export function useErrorsRevealed(): boolean {
  return useFieldErrors((s) => s.revealed)
}

export const fieldErrorsActions = {
  hasErrors: (): boolean => Object.values(useFieldErrors.getState().entries).some((e) => e.error !== null),
  reveal: () => useFieldErrors.setState({ revealed: true }),
  /** Новый расчёт или загружен другой: ошибки снова показываются только у тронутых полей. */
  conceal: () => useFieldErrors.setState({ revealed: false }),
  /**
   * Фокус на первое ошибочное поле в порядке документа. Если оно в свёрнутой панели — панель закрепляется,
   * фокус переводится на следующем кадре (после снятия `inert`). Возвращает, нашлось ли поле.
   */
  focusFirst: (): boolean => {
    const elements = Object.values(useFieldErrors.getState().entries)
      .filter((e) => e.error !== null)
      .map((e) => e.element())
      .filter((el): el is HTMLElement => el !== null && el.isConnected)
    if (elements.length === 0) return false
    elements.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    const first = elements[0]!
    const side = first.closest<HTMLElement>('[data-side]')?.dataset.side as PanelSide | undefined
    if (side && usePanels.getState()[side] !== 'pinned') {
      panelsActions.pin(side)
      requestAnimationFrame(() => requestAnimationFrame(() => first.focus()))
    } else {
      first.focus()
    }
    return true
  },
}
