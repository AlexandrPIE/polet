/**
 * Боковая панель оболочки с ручкой — поведение по ARCHITECTURE §13.5.
 * Компонент только переводит действия пользователя в события автомата (features/workspace/panels.ts):
 *  - наведение на ручку (мышь, перо) 80 мс → peek; уход с ручки и панели 250 мс, фокус не внутри → collapsed;
 *  - щелчок, Enter, Пробел, касание → toggle;
 *  - перетаскивание ручки > 48 px внутрь → pinned, закреплённой наружу → collapsed;
 *  - Escape при фокусе внутри peek → collapsed, фокус на ручку.
 * Свёрнутая панель: `inert` + `visibility: hidden` — в ней нет фокусируемых элементов.
 *
 * Содержимое приходит порталом (Slot), поэтому слушатели панели — нативные DOM-события:
 * синтетические события React из портала идут по дереву React, а не по DOM.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '@/shared/lib/cn'
import type { SideGeometry } from '@/shared/lib/layout'
import {
  LEAVE_DELAY_MS,
  PEEK_DELAY_MS,
  usePanels,
  type PanelMode,
  type PanelSide,
} from '@/features/workspace/panels'
import { useSlotRef } from './slots'

/** Запас вокруг панели, в котором курсор ещё считается «над панелью»: зазор 12 + ручка. */
const ZONE_PAD_PX = 24

const LABEL: Record<PanelSide, string> = { left: 'Панель параметров', right: 'Панель результатов' }

/** Элемент внутри панели или во всплывающем слое (список Radix), открытом из неё. */
function isWithinPanel(panel: HTMLElement | null, el: Element | null): boolean {
  if (!panel || !el) return false
  return panel.contains(el) || el.closest('[data-radix-popper-content-wrapper]') != null
}

export function SidePanel({
  side,
  mode,
  present,
  geometry,
  compact,
}: {
  side: PanelSide
  mode: PanelMode
  present: boolean
  geometry: SideGeometry
  compact: boolean
}) {
  const dispatch = usePanels((s) => s.dispatch)
  const slotRef = useSlotRef(side)
  const panelRef = useRef<HTMLElement | null>(null)
  const handleRef = useRef<HTMLButtonElement | null>(null)
  const modeRef = useRef(mode)
  modeRef.current = mode

  const timers = useRef<{ enter?: number; leave?: number }>({})
  const overHandle = useRef(false)
  /** Последняя позиция мыши или пера (null — курсор вне окна). */
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const drag = useRef<{ pointerId: number; startX: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const [dragOffset, setDragOffset] = useState(0)

  const panelId = `shell-panel-${side}`
  const open = mode !== 'collapsed'

  function clearEnter() {
    window.clearTimeout(timers.current.enter)
    timers.current.enter = undefined
  }
  function clearLeave() {
    window.clearTimeout(timers.current.leave)
    timers.current.leave = undefined
  }
  /**
   * Курсор над панелью или ручкой. Зона панели расширена на ширину зазора и ручки: при открытии
   * ручка уезжает к краю панели, и курсор, оставшийся у края экрана, не должен её сворачивать.
   */
  function pointerInZone(): boolean {
    const p = pointer.current
    const panel = panelRef.current
    if (!p || !panel) return false
    const r = panel.getBoundingClientRect()
    const pad = ZONE_PAD_PX
    return p.x >= r.left - pad && p.x <= r.right + pad && p.y >= r.top - pad && p.y <= r.bottom + pad
  }
  function scheduleLeave() {
    if (modeRef.current !== 'peek' || timers.current.leave !== undefined) return
    timers.current.leave = window.setTimeout(() => {
      timers.current.leave = undefined
      if (modeRef.current !== 'peek') return
      if (overHandle.current || pointerInZone()) return
      if (isWithinPanel(panelRef.current, document.activeElement)) return
      dispatch({ type: 'unpeek', side })
    }, LEAVE_DELAY_MS)
  }

  // Пока панель открыта временно — следим за курсором по всему окну.
  useEffect(() => {
    if (mode !== 'peek') {
      clearLeave()
      return
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      pointer.current = { x: e.clientX, y: e.clientY }
      if (pointerInZone() || overHandle.current) clearLeave()
      else scheduleLeave()
    }
    const onWindowLeave = () => {
      pointer.current = null
      scheduleLeave()
    }
    document.addEventListener('pointermove', onMove)
    document.documentElement.addEventListener('pointerleave', onWindowLeave)
    if (!pointerInZone() && !overHandle.current) scheduleLeave()
    return () => {
      document.removeEventListener('pointermove', onMove)
      document.documentElement.removeEventListener('pointerleave', onWindowLeave)
    }
    // pointerInZone и scheduleLeave читают состояние через ref.
  }, [mode])

  // Нативные слушатели панели: содержимое пришло порталом, синтетические события React
  // из портала идут по дереву React, а не по DOM.
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget instanceof Element ? e.relatedTarget : null
      if (isWithinPanel(panel, next) || next === handleRef.current) return
      scheduleLeave()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || modeRef.current !== 'peek') return
      e.preventDefault()
      dispatch({ type: 'escape', side })
      handleRef.current?.focus()
    }
    panel.addEventListener('focusout', onFocusOut)
    panel.addEventListener('keydown', onKeyDown)
    return () => {
      panel.removeEventListener('focusout', onFocusOut)
      panel.removeEventListener('keydown', onKeyDown)
    }
  }, [side, dispatch])

  // Свернулась, пока фокус был внутри (например, после «Рассчитать») — фокус на ручку, не в никуда.
  useEffect(() => {
    if (mode === 'collapsed' && panelRef.current?.contains(document.activeElement)) handleRef.current?.focus()
  }, [mode])

  useEffect(
    () => () => {
      clearEnter()
      clearLeave()
    },
    [],
  )

  // ── Ручка ──
  function onHandlePointerEnter(e: ReactPointerEvent) {
    if (e.pointerType === 'touch') return
    overHandle.current = true
    pointer.current = { x: e.clientX, y: e.clientY }
    clearLeave()
    if (modeRef.current === 'collapsed') {
      clearEnter()
      timers.current.enter = window.setTimeout(() => {
        timers.current.enter = undefined
        if (overHandle.current && modeRef.current === 'collapsed') dispatch({ type: 'peek', side })
      }, PEEK_DELAY_MS)
    }
  }
  function onHandlePointerLeave(e: ReactPointerEvent) {
    if (e.pointerType === 'touch') return
    overHandle.current = false
    clearEnter()
    scheduleLeave()
  }
  function onHandlePointerDown(e: ReactPointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return
    drag.current = { pointerId: e.pointerId, startX: e.clientX, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function onHandlePointerMove(e: ReactPointerEvent) {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.startX
    if (!d.moved && Math.abs(dx) > 4) d.moved = true
    if (d.moved) {
      const inward = side === 'left' ? dx : -dx
      const clamped = Math.max(-64, Math.min(160, inward))
      setDragOffset(side === 'left' ? clamped : -clamped)
    }
  }
  function endDrag(e: ReactPointerEvent, cancelled: boolean) {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    drag.current = null
    setDragOffset(0)
    if (!d.moved) return
    // Щелчок, который браузер может прислать сразу после перетаскивания, не должен переключать панель.
    suppressClick.current = true
    window.setTimeout(() => {
      suppressClick.current = false
    }, 0)
    if (cancelled) return
    const dx = e.clientX - d.startX
    dispatch({ type: 'drag', side, inward: side === 'left' ? dx : -dx })
  }
  function onHandleClick(e: ReactMouseEvent) {
    // detail === 0 — нажатие с клавиатуры (Enter, Пробел): его не подавляем.
    if (suppressClick.current && e.detail !== 0) {
      suppressClick.current = false
      return
    }
    clearEnter()
    dispatch({ type: 'toggle', side })
  }

  const handlePos = open ? geometry.handleOpen : geometry.handleCollapsed
  const Chevron = (side === 'left') === open ? ChevronLeft : ChevronRight
  const { panel } = geometry

  return (
    <>
      <aside
        ref={panelRef}
        id={panelId}
        aria-label={LABEL[side]}
        hidden={!present}
        inert={!open}
        data-side={side}
        data-state={mode}
        className={cn(
          // Прижата к шапке и футеру; левая — вплотную к навигации, правая — к краю экрана.
          'glass shell-panel absolute z-20 flex flex-col overflow-hidden border-y-0',
          side === 'left' ? 'border-l-0' : 'border-r-0',
          compact && 'z-30',
        )}
        style={{ left: panel.left, top: panel.top, width: panel.width, height: panel.height }}
      >
        <div ref={slotRef} className="flex min-h-0 flex-1 flex-col" />
      </aside>
      {present ? (
        <button
          ref={handleRef}
          type="button"
          aria-label={LABEL[side]}
          aria-expanded={open}
          aria-controls={panelId}
          data-side={side}
          data-state={mode}
          data-dragging={dragOffset !== 0 || undefined}
          className={cn(
            'glass shell-handle absolute z-20 grid touch-none place-items-center text-ink-2 focus-ring hover:text-blue',
            side === 'left' ? 'border-l-0' : 'border-r-0',
            compact && 'z-30',
          )}
          data-density="thin"
          style={{
            left: handlePos.left,
            top: handlePos.top,
            transform: dragOffset ? `translateX(${dragOffset}px)` : undefined,
          }}
          onPointerEnter={onHandlePointerEnter}
          onPointerLeave={onHandlePointerLeave}
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={(e) => endDrag(e, false)}
          onPointerCancel={(e) => endDrag(e, true)}
          onClick={onHandleClick}
        >
          <Chevron aria-hidden className="size-3.5" strokeWidth={2.2} />
        </button>
      ) : null}
    </>
  )
}
