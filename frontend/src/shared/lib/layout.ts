/**
 * Геометрия оболочки (DESIGN §2, кадр 1 макета). Одни и те же числа используют
 * AppShell (положение панелей и свободной области) и карта (отступы камеры),
 * поэтому они живут здесь, а не в CSS.
 */
export const LAYOUT = {
  gap: 12, // зазор между плавающими элементами карты
  /** Шапка во всю ширину, прижата к верхнему краю. */
  topbarHeight: 48,
  /** Футер во всю ширину, прижат к нижнему краю: демо-режим, часы сценария, атрибуция. */
  footerHeight: 28,
  /** Навигация — левый край сайдбара, от шапки до футера. */
  dockWidth: 64,
  leftWidth: 344,
  rightWidth: 384,
  handleWidth: 16,
  handleHeight: 56,
  /** Отступ элементов свободной области от края панели: язычок ручки 16 + зазор 12. */
  overlayInset: 28,
  /** Высота свёрнутой полосы нижнего листа «Детали расчёта». */
  sheetBarHeight: 42,
  /** Высота нижней навигации на узком экране (< 900 px), над футером. */
  compactDockHeight: 56,
  /** Уже — одновременно закрепляется только одна боковая панель. */
  narrowBelow: 1280,
  /** Уже — панели становятся выезжающими листами, навигация уходит вниз. */
  compactBelow: 900,
} as const

export type LayoutMode = 'wide' | 'narrow' | 'compact'

export function layoutMode(width: number): LayoutMode {
  if (width < LAYOUT.compactBelow) return 'compact'
  if (width < LAYOUT.narrowBelow) return 'narrow'
  return 'wide'
}

export interface Viewport {
  width: number
  height: number
}

/** Отступы от краёв окна, px. */
export interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface SideGeometry {
  /** Панель (когда открыта: pinned или peek). */
  panel: Rect
  /** Ручка у внутреннего края открытой панели. */
  handleOpen: { left: number; top: number }
  /** Ручка у края экрана, когда панель свёрнута. */
  handleCollapsed: { left: number; top: number }
}

export interface ShellGeometry {
  mode: LayoutMode
  /** Верх области под шапкой: 48. */
  contentTop: number
  /** Низ области: над футером (28), на узком экране — над нижней навигацией и футером. */
  contentBottom: number
  left: SideGeometry
  right: SideGeometry
  /**
   * Свободная область карты — отступы от краёв окна. Считается только по ЗАКРЕПЛЁННЫМ
   * панелям: временно открытая (peek) плавает поверх и раскладку не двигает.
   */
  free: Insets
}

export interface GeometryInput {
  viewport: Viewport
  /** Панель закреплена и присутствует в текущем режиме. */
  pinned: { left: boolean; right: boolean }
}

export function computeGeometry({ viewport, pinned }: GeometryInput): ShellGeometry {
  const { topbarHeight, footerHeight, dockWidth, leftWidth, rightWidth, handleWidth, handleHeight, overlayInset } = LAYOUT
  const mode = layoutMode(viewport.width)
  // Шапка, сайдбар и футер прижаты к краям экрана: между ними и краем зазора нет.
  const contentTop = topbarHeight
  const contentBottom = mode === 'compact' ? footerHeight + LAYOUT.compactDockHeight : footerHeight
  const height = Math.max(0, viewport.height - contentTop - contentBottom)
  const handleTop = Math.round(contentTop + height / 2 - handleHeight / 2)

  if (mode === 'compact') {
    const width = Math.max(0, Math.min(leftWidth + 40, viewport.width - handleWidth))
    const rWidth = Math.max(0, Math.min(rightWidth + 40, viewport.width - handleWidth))
    return {
      mode,
      contentTop,
      contentBottom,
      left: {
        panel: { left: 0, top: contentTop, width, height },
        handleOpen: { left: width, top: handleTop },
        handleCollapsed: { left: 0, top: handleTop },
      },
      right: {
        panel: { left: viewport.width - rWidth, top: contentTop, width: rWidth, height },
        handleOpen: { left: viewport.width - rWidth - handleWidth, top: handleTop },
        handleCollapsed: { left: viewport.width - handleWidth, top: handleTop },
      },
      // На узком экране панели — листы поверх карты: камера их не учитывает.
      free: { top: contentTop, bottom: contentBottom, left: overlayInset, right: overlayInset },
    }
  }

  const leftPanelLeft = dockWidth // 64: панель продолжает навигацию, вместе — сайдбар
  const leftPanelRight = leftPanelLeft + leftWidth // 408
  const rightPanelLeft = viewport.width - rightWidth // 982 при 1366

  return {
    mode,
    contentTop,
    contentBottom,
    left: {
      panel: { left: leftPanelLeft, top: contentTop, width: leftWidth, height },
      handleOpen: { left: leftPanelRight, top: handleTop },
      handleCollapsed: { left: dockWidth, top: handleTop },
    },
    right: {
      panel: { left: rightPanelLeft, top: contentTop, width: rightWidth, height },
      handleOpen: { left: rightPanelLeft - handleWidth, top: handleTop },
      handleCollapsed: { left: viewport.width - handleWidth, top: handleTop },
    },
    free: {
      top: contentTop,
      bottom: contentBottom,
      left: (pinned.left ? leftPanelRight : dockWidth) + overlayInset,
      right: (pinned.right ? rightWidth : 0) + overlayInset,
    },
  }
}
