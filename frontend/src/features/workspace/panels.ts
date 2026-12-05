/**
 * Автомат боковых панелей — ARCHITECTURE §13.5.
 *
 * Состояние каждой стороны: `pinned` (открыта постоянно, камера учитывает её отступом) ·
 * `collapsed` (скрыта, видна ручка) · `peek` (открыта временно, камера не меняется).
 *
 * `panelsReducer` — чистая функция, вся логика переходов здесь (и в тестах).
 * Задержки наведения, перетаскивание и фокус — в компоненте ручки (app/shell/SidePanel.tsx):
 * он лишь превращает действия пользователя в события этого автомата.
 *
 * Карта подписывается на отступы под закреплённые панели:
 *   subscribeCameraPadding((padding) => map.easeTo({ padding, duration }))  // вне React
 *   const padding = useCameraPadding()                                       // в React
 */
import { useMemo } from 'react'
import { create } from 'zustand'
import { computeGeometry, layoutMode, type Insets, type LayoutMode, type ShellGeometry, type Viewport } from '@/shared/lib/layout'

export type PanelSide = 'left' | 'right'
export type PanelMode = 'pinned' | 'collapsed' | 'peek'

export const PANEL_SIDES: readonly PanelSide[] = ['left', 'right']

/** Задержки и порог — §13.5. */
export const PEEK_DELAY_MS = 80
export const LEAVE_DELAY_MS = 250
export const DRAG_THRESHOLD_PX = 48

export interface PanelsState {
  left: PanelMode
  right: PanelMode
  /** Ширина окна < 1280: одновременно закреплена только одна сторона. */
  narrow: boolean
}

export type PanelsEvent =
  /** Успешный расчёт → обе стороны свёрнуты. */
  | { type: 'calculated' }
  /** Наведение на ручку (компонент выждал PEEK_DELAY_MS). */
  | { type: 'peek'; side: PanelSide }
  /** Курсор покинул ручку и панель (выждано LEAVE_DELAY_MS), фокус не внутри. */
  | { type: 'unpeek'; side: PanelSide }
  /** Щелчок, Enter или Пробел на ручке, касание на устройстве без наведения. */
  | { type: 'toggle'; side: PanelSide }
  /** Ручку отпустили после перетаскивания. `inward` — смещение внутрь карты, px (наружу — отрицательное). */
  | { type: 'drag'; side: PanelSide; inward: number }
  /** Escape при фокусе внутри панели. */
  | { type: 'escape'; side: PanelSide }
  /** Кнопка «Показать панели». */
  | { type: 'showAll' }
  /** Кнопка «Скрыть панели»: обе стороны свёрнуты, карта во всю ширину. */
  | { type: 'hideAll' }
  /** Программно закрепить или свернуть. */
  | { type: 'pin'; side: PanelSide }
  | { type: 'collapse'; side: PanelSide }
  /** Изменилась ширина окна. */
  | { type: 'viewport'; narrow: boolean }

const other = (side: PanelSide): PanelSide => (side === 'left' ? 'right' : 'left')

function pin(state: PanelsState, side: PanelSide): PanelsState {
  const next: PanelsState = { ...state, [side]: 'pinned' }
  // На узком экране закреплённой может быть только одна сторона.
  if (state.narrow && next[other(side)] === 'pinned') next[other(side)] = 'collapsed'
  return next
}

function set(state: PanelsState, side: PanelSide, mode: PanelMode): PanelsState {
  return state[side] === mode ? state : { ...state, [side]: mode }
}

export function initialPanelsState(narrow = false): PanelsState {
  return { left: 'pinned', right: narrow ? 'collapsed' : 'pinned', narrow }
}

export function panelsReducer(state: PanelsState, event: PanelsEvent): PanelsState {
  switch (event.type) {
    // После расчёта форма уходит, результаты (выгода дрона, карточки транспорта) остаются на виду.
    case 'calculated':
      return state.left === 'collapsed' && state.right === 'pinned'
        ? state
        : { ...state, left: 'collapsed', right: 'pinned' }

    case 'peek':
      return state[event.side] === 'collapsed' ? set(state, event.side, 'peek') : state

    case 'unpeek':
      return state[event.side] === 'peek' ? set(state, event.side, 'collapsed') : state

    case 'toggle':
      return state[event.side] === 'pinned' ? set(state, event.side, 'collapsed') : pin(state, event.side)

    case 'drag': {
      if (event.inward > DRAG_THRESHOLD_PX) {
        return state[event.side] === 'pinned' ? state : pin(state, event.side)
      }
      if (event.inward < -DRAG_THRESHOLD_PX) return set(state, event.side, 'collapsed')
      return state
    }

    case 'escape':
      return state[event.side] === 'peek' ? set(state, event.side, 'collapsed') : state

    case 'showAll':
      return state.narrow ? pin(set(state, 'right', 'collapsed'), 'left') : { ...state, left: 'pinned', right: 'pinned' }

    case 'hideAll':
      return state.left === 'collapsed' && state.right === 'collapsed' ? state : { ...state, left: 'collapsed', right: 'collapsed' }

    case 'pin':
      return state[event.side] === 'pinned' ? state : pin(state, event.side)

    case 'collapse':
      return set(state, event.side, 'collapsed')

    case 'viewport': {
      if (event.narrow === state.narrow) return state
      const next = { ...state, narrow: event.narrow }
      if (event.narrow && next.left === 'pinned' && next.right === 'pinned') next.right = 'collapsed'
      return next
    }
  }
}

/** Сторона открыта (закреплена или временно). */
export const isOpen = (mode: PanelMode): boolean => mode !== 'collapsed'

// ── Стор ────────────────────────────────────────────────────────────────

/** Какие слоты заполнены текущим маршрутом. Пустая сторона не рисуется и камеру не сдвигает. */
export interface PanelPresence {
  left: boolean
  right: boolean
  bottom: boolean
  center: boolean
}

export type PresenceSlot = keyof PanelPresence

export interface PanelsStore extends PanelsState {
  viewport: Viewport
  present: PanelPresence
  dispatch: (event: PanelsEvent) => void
  setViewport: (viewport: Viewport) => void
  setPresent: (slot: PresenceSlot, present: boolean) => void
}

function initialViewport(): Viewport {
  if (typeof window === 'undefined') return { width: 1366, height: 768 }
  return { width: window.innerWidth, height: window.innerHeight }
}

const startViewport = initialViewport()

export const usePanels = create<PanelsStore>()((setState, getState) => ({
  ...initialPanelsState(layoutMode(startViewport.width) !== 'wide'),
  viewport: startViewport,
  present: { left: false, right: false, bottom: false, center: false },
  dispatch: (event) => {
    const s = getState()
    const next = panelsReducer({ left: s.left, right: s.right, narrow: s.narrow }, event)
    if (next.left !== s.left || next.right !== s.right || next.narrow !== s.narrow) setState(next)
  },
  setViewport: (viewport) => {
    const s = getState()
    if (s.viewport.width === viewport.width && s.viewport.height === viewport.height) return
    const narrow = layoutMode(viewport.width) !== 'wide'
    const next = panelsReducer({ left: s.left, right: s.right, narrow: s.narrow }, { type: 'viewport', narrow })
    setState({ ...next, viewport })
  },
  setPresent: (slot, present) => {
    const s = getState()
    if (s.present[slot] !== present) setState({ present: { ...s.present, [slot]: present } })
  },
}))

/** Короткие действия для других модулей (без хуков). */
export const panelsActions = {
  /** Вызвать после успешного «Рассчитать» (§13.2 п. 3). */
  calculated: () => usePanels.getState().dispatch({ type: 'calculated' }),
  showAll: () => usePanels.getState().dispatch({ type: 'showAll' }),
  hideAll: () => usePanels.getState().dispatch({ type: 'hideAll' }),
  /** Кнопка в шапке: есть закреплённая панель — скрыть обе, иначе показать. */
  toggleAll: () => (anyPanelPinned(usePanels.getState()) ? panelsActions.hideAll() : panelsActions.showAll()),
  /**
   * Сменился режим (журнал, заявки, расчёт…): панели — как по умолчанию. Иначе левая панель, свёрнутая
   * после «Рассчитать», остаётся свёрнутой в новом режиме, и его содержимое (например, список журнала) не видно.
   */
  modeChanged: () => usePanels.getState().dispatch({ type: 'showAll' }),
  pin: (side: PanelSide) => usePanels.getState().dispatch({ type: 'pin', side }),
  collapse: (side: PanelSide) => usePanels.getState().dispatch({ type: 'collapse', side }),
}

// ── Производные значения ─────────────────────────────────────────────────

type LayoutInput = Pick<PanelsStore, 'left' | 'right' | 'viewport' | 'present'>

/** Закреплена и присутствует в текущем режиме. */
export function isPinnedPresent(state: LayoutInput, side: PanelSide): boolean {
  return state.present[side] && state[side] === 'pinned'
}

/** Хотя бы одна панель текущего режима закреплена — кнопка в шапке её скроет. */
export function anyPanelPinned(state: LayoutInput): boolean {
  return PANEL_SIDES.some((side) => isPinnedPresent(state, side))
}

export function selectGeometry(state: LayoutInput): ShellGeometry {
  return computeGeometry({
    viewport: state.viewport,
    pinned: { left: isPinnedPresent(state, 'left'), right: isPinnedPresent(state, 'right') },
  })
}

export interface CameraPadding extends Insets {
  /** Режим раскладки (на узком экране < 900 px панели — листы поверх карты и не учитываются). */
  mode: LayoutMode
}

/**
 * Отступы камеры под закреплённые панели (§13.5): свободная область карты в px от краёв окна.
 * Верх — под верхней строкой; блок А/Б и HUD карта добавляет к этим отступам сама.
 * Временно открытая (peek) панель отступы НЕ меняет.
 */
export function selectCameraPadding(state: LayoutInput): CameraPadding {
  const g = selectGeometry(state)
  return { mode: g.mode, ...g.free }
}

export function sameInsets(a: Insets, b: Insets): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left
}

/**
 * Подписка на изменение отступов камеры: закрепили/свернули панель, сменился режим,
 * изменился размер окна. Слушатель НЕ вызывается при peek. Возвращает отписку.
 */
export function subscribeCameraPadding(listener: (padding: CameraPadding, previous: CameraPadding) => void): () => void {
  let prev = selectCameraPadding(usePanels.getState())
  return usePanels.subscribe((state) => {
    const next = selectCameraPadding(state)
    if (sameInsets(next, prev) && next.mode === prev.mode) return
    const before = prev
    prev = next
    listener(next, before)
  })
}

/** Отступы камеры как значение React (стабильная ссылка, пока числа не изменились). */
export function useCameraPadding(): CameraPadding {
  const left = usePanels((s) => isPinnedPresent(s, 'left'))
  const right = usePanels((s) => isPinnedPresent(s, 'right'))
  const width = usePanels((s) => s.viewport.width)
  const height = usePanels((s) => s.viewport.height)
  return useMemo(() => {
    const g = computeGeometry({ viewport: { width, height }, pinned: { left, right } })
    return { mode: g.mode, ...g.free }
  }, [left, right, width, height])
}
