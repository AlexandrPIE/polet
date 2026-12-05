/**
 * Геометрия оболочки (DESIGN §2, кадр 1 макета). Одни и те же числа используют
 * AppShell (положение панелей и свободной области) и карта (отступы камеры),
 * поэтому они живут здесь, а не в CSS.
 */
export const LAYOUT = {
  gap: 12, // отступ от края экрана и между панелями
  topbarHeight: 52,
  dockWidth: 60,
  leftWidth: 336,
  rightWidth: 376,
  handleWidth: 20,
  handleHeight: 72,
  /** Отступ элементов свободной области от края панели: зазор 12 + язычок ручки. */
  overlayInset: 24,
  /** Высота свёрнутой полосы нижнего листа «Детали расчёта». */
  sheetBarHeight: 42,
  /** Высота нижней навигации на узком экране (< 900 px). */
  compactDockHeight: 60,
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
  /** Верх области под верхней строкой: 12 + 52 + 12 = 76. */
  contentTop: number
  /** Низ области (отступ снизу): 12, на узком экране — над нижней навигацией. */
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
  const { gap, topbarHeight, dockWidth, leftWidth, rightWidth, handleWidth, handleHeight, overlayInset } = LAYOUT
  const mode = layoutMode(viewport.width)
  const contentTop = gap + topbarHeight + gap
  const contentBottom = mode === 'compact' ? gap + LAYOUT.compactDockHeight + gap : gap
  const height = Math.max(0, viewport.height - contentTop - contentBottom)
  const handleTop = Math.round(viewport.height / 2 - handleHeight / 2)

  if (mode === 'compact') {
    const width = Math.max(0, Math.min(leftWidth + 40, viewport.width - gap * 2 - handleWidth))
    const rWidth = Math.max(0, Math.min(rightWidth + 40, viewport.width - gap * 2 - handleWidth))
    return {
      mode,
      contentTop,
      contentBottom,
      left: {
        panel: { left: gap, top: contentTop, width, height },
        handleOpen: { left: gap + width, top: handleTop },
        handleCollapsed: { left: 0, top: handleTop },
      },
      right: {
        panel: { left: viewport.width - gap - rWidth, top: contentTop, width: rWidth, height },
        handleOpen: { left: viewport.width - gap - rWidth - handleWidth, top: handleTop },
        handleCollapsed: { left: viewport.width - handleWidth, top: handleTop },
      },
      // На узком экране панели — листы поверх карты: камера их не учитывает.
      free: { top: contentTop, bottom: contentBottom, left: overlayInset, right: overlayInset },
    }
  }

  const leftPanelLeft = gap + dockWidth + gap // 84
  const leftPanelRight = leftPanelLeft + leftWidth // 420
  const rightPanelLeft = viewport.width - gap - rightWidth // 978 при 1366
  const dockRight = gap + dockWidth // 72

  return {
    mode,
    contentTop,
    contentBottom,
    left: {
      panel: { left: leftPanelLeft, top: contentTop, width: leftWidth, height },
      handleOpen: { left: leftPanelRight, top: handleTop },
      handleCollapsed: { left: dockRight, top: handleTop },
    },
    right: {
      panel: { left: rightPanelLeft, top: contentTop, width: rightWidth, height },
      handleOpen: { left: rightPanelLeft - handleWidth, top: handleTop },
      handleCollapsed: { left: viewport.width - handleWidth, top: handleTop },
    },
    free: {
      top: contentTop,
      bottom: contentBottom,
      left: (pinned.left ? leftPanelRight : dockRight) + overlayInset,
      right: viewport.width - (pinned.right ? rightPanelLeft : viewport.width) + overlayInset,
    },
  }
}
