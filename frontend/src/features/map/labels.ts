/**
 * Подписи маркеров мониторинга («устарело · 38 с», «по плану · расчёт, не телеметрия»): по какую сторону
 * от маркера их ставить, чтобы они не уходили за край свободной области карты и не прятались под легенду,
 * HUD или плашку «Связь потеряна». Порядок: предпочтительная сторона, противоположная, над маркером, под ним.
 */
import type { Map as MaplibreMap } from 'maplibre-gl'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { CameraPadding } from '@/features/workspace/panels'
import { overlayRects } from './runtime'

export type LabelSide = 'left' | 'right' | 'top' | 'bottom'

/** Прямоугольник в px относительно холста карты. */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** Расстояние от края маркера до подписи (`.polet-marker-label`), px. */
export const LABEL_GAP = 10
/** Запас от края свободной области, px. */
const EDGE = 8

export interface LabelSideInput {
  /** Маркер (его элемент), к которому привязана подпись. */
  marker: Box
  labelWidth: number
  labelHeight: number
  preferred: LabelSide
  /** Свободная область: холст без закреплённых панелей. */
  area: Box
  /** Легенда, HUD. */
  obstacles: Box[]
  gap?: number
}

function labelBox(i: LabelSideInput, side: LabelSide): Box {
  const gap = i.gap ?? LABEL_GAP
  if (side === 'top' || side === 'bottom') {
    const cx = (i.marker.left + i.marker.right) / 2
    const left = cx - i.labelWidth / 2
    const right = cx + i.labelWidth / 2
    return side === 'top'
      ? { left, right, top: i.marker.top - gap - i.labelHeight, bottom: i.marker.top - gap }
      : { left, right, top: i.marker.bottom + gap, bottom: i.marker.bottom + gap + i.labelHeight }
  }
  const cy = (i.marker.top + i.marker.bottom) / 2
  const top = cy - i.labelHeight / 2
  const bottom = cy + i.labelHeight / 2
  return side === 'left'
    ? { left: i.marker.left - gap - i.labelWidth, right: i.marker.left - gap, top, bottom }
    : { left: i.marker.right + gap, right: i.marker.right + gap + i.labelWidth, top, bottom }
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return w > 0 && h > 0 ? w * h : 0
}

/** Сколько подписи не видно, px²: вне свободной области и под легендой, HUD или плашкой. */
function hiddenArea(i: LabelSideInput, side: LabelSide): number {
  const box = labelBox(i, side)
  const w = box.right - box.left
  const h = box.bottom - box.top
  const outX = Math.min(w, Math.max(0, i.area.left - box.left) + Math.max(0, box.right - i.area.right))
  const outY = Math.min(h, Math.max(0, i.area.top - box.top) + Math.max(0, box.bottom - i.area.bottom))
  let hidden = outX * h + outY * w - outX * outY
  for (const o of i.obstacles) hidden += overlap(box, o)
  return hidden
}

const OPPOSITE: Record<LabelSide, LabelSide> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }

/**
 * Сторона подписи: первая по порядку (предпочтительная, противоположная, над маркером, под ним), где подпись
 * видна целиком; иначе та, где её видно больше. Ничья — раньше по порядку (подпись не прыгает без причины).
 */
export function chooseLabelSide(i: LabelSideInput): LabelSide {
  const order: LabelSide[] = [i.preferred, OPPOSITE[i.preferred]]
  for (const s of ['top', 'bottom'] as const) if (!order.includes(s)) order.push(s)
  let best = order[0]!
  let bestHidden = Infinity
  for (const side of order) {
    const hidden = hiddenArea(i, side)
    if (hidden === 0) return side
    if (hidden < bestHidden) {
      best = side
      bestHidden = hidden
    }
  }
  return best
}

/**
 * Сторона подписи маркера на живой карте: пересчитывается при движении камеры, смене размера карты,
 * перемещении маркера (`deps`) и изменении закреплённых панелей. Подпись — `labelRef`, маркер — её родитель.
 */
export function useLabelSide(
  map: MaplibreMap | null,
  labelRef: RefObject<HTMLElement | null>,
  preferred: LabelSide,
  padding: CameraPadding,
  deps: readonly unknown[],
): LabelSide {
  const [side, setSide] = useState<LabelSide>(preferred)
  const pad = useRef(padding)
  pad.current = padding
  useEffect(() => {
    if (!map) return
    let raf = 0
    const update = () => {
      raf = 0
      const label = labelRef.current
      const anchor = label?.parentElement
      if (!label || !anchor) return
      const canvas = map.getCanvas()
      const c = canvas.getBoundingClientRect()
      const a = anchor.getBoundingClientRect()
      const p = pad.current
      setSide(
        chooseLabelSide({
          marker: { left: a.left - c.left, right: a.right - c.left, top: a.top - c.top, bottom: a.bottom - c.top },
          labelWidth: label.offsetWidth,
          labelHeight: label.offsetHeight,
          preferred,
          area: { left: p.left + EDGE, top: p.top, right: c.width - p.right - EDGE, bottom: c.height - p.bottom },
          obstacles: overlayRects(canvas),
        }),
      )
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    schedule()
    map.on('move', schedule)
    map.on('resize', schedule)
    return () => {
      cancelAnimationFrame(raf)
      map.off('move', schedule)
      map.off('resize', schedule)
    }
    // Пересчёт по перемещению маркера (deps) и панелям.
  }, [map, preferred, padding, ...deps])
  return side
}
