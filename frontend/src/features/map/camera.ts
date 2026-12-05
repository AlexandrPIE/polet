/**
 * Камера (ARCHITECTURE §13.3, §13.5): наклон 55°, поворот по азимуту маршрута, вписывание маршрута
 * в свободную область карты — между закреплёнными панелями, под блоком А/Б и над легендой и HUD.
 */
import type { Map as MaplibreMap, PaddingOptions } from 'maplibre-gl'
import type { CameraPadding } from '@/features/workspace/panels'
import { PITCH_3D } from './config'
import { bearingOf, boundsOf, type LngLat } from './geometry'

/** Место под элементами свободной области поверх отступов панелей, px. */
export const OVERLAY_ROOM = {
  /** Блок А/Б (56) + метка симуляции (24) + одна плашка под ними (≈ 44) + зазоры. */
  top: 160,
  /** Легенда (до 5 строк, ≈ 130) или HUD (≈ 80) + строка атрибуции + зазор. */
  bottom: 168,
  /** Колонка управления картой справа (40) + зазоры. */
  right: 64,
  left: 24,
} as const

/** Отступы камеры: свободная область + место под блок А/Б, легенду, HUD и управление. */
export function cameraPaddingFor(p: CameraPadding): Required<PaddingOptions> {
  return {
    top: p.top + OVERLAY_ROOM.top,
    bottom: p.bottom + OVERLAY_ROOM.bottom,
    left: p.left + OVERLAY_ROOM.left,
    right: p.right + OVERLAY_ROOM.right,
  }
}

export interface FitOptions {
  padding: CameraPadding
  view3d: boolean
  duration: number
  /** Поворачивать по маршруту (для маршрута — да, для обзора всех точек — нет). */
  alongRoute: boolean
  maxZoom?: number
}

/** Насколько можно приблизить вписанный кадр в 3D: наклон сжимает высоту кадра на экране. */
const PITCH_ZOOM_BONUS = 0.3

/** Вписать линию (или набор точек) в свободную область. Возвращает `false`, если вписывать нечего. */
export function fitCoordinates(map: MaplibreMap, coords: readonly LngLat[], o: FitOptions): boolean {
  const b = boundsOf(coords)
  if (!b) return false
  const bearing = o.view3d && o.alongRoute ? bearingOf(coords) : 0
  const pitch = o.view3d ? PITCH_3D : 0
  const maxZoom = o.maxZoom ?? 12.5
  const pad = cameraPaddingFor(o.padding)
  // Свободная область может оказаться меньше отступов (узкое окно): тогда вписываем без запаса.
  const canvas = map.getCanvas()
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  const fits = pad.left + pad.right < w - 40 && pad.top + pad.bottom < h - 40
  const padding = fits ? pad : { top: 12, bottom: 12, left: 12, right: 12 }
  // MapLibre 6: `absolutePadding` заменяет текущий отступ карты, а не добавляет к нему.
  // cameraForBounds считает кадр для плоской карты и наклон не учитывает.
  const cam = map.cameraForBounds(b, { padding, absolutePadding: true, bearing, maxZoom })
  if (!cam || cam.zoom === undefined || !cam.center) return false
  let zoom = cam.zoom
  if (pitch > 0) zoom = Math.min(maxZoom, zoom + pitchZoomBonus(b, zoom, o.alongRoute, w - padding.left - padding.right, h - padding.top - padding.bottom))
  map.easeTo({ center: cam.center, zoom, bearing, pitch, padding, duration: o.duration, essential: false })
  return true
}

/**
 * Прибавка масштаба в 3D. Кадр, упёршийся в высоту, после наклона занимает её не целиком — можно приблизить,
 * пока не упрёмся в ширину. Линия вдоль маршрута повёрнута вертикально, ширины у неё почти нет.
 */
function pitchZoomBonus(b: [LngLat, LngLat], zoom: number, alongRoute: boolean, availW: number, availH: number): number {
  if (alongRoute) return PITCH_ZOOM_BONUS
  const scale = 512 * 2 ** zoom
  const x = (lon: number) => ((lon + 180) / 360) * scale
  const y = (lat: number) => ((180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360) * scale
  const dw = Math.abs(x(b[1][0]) - x(b[0][0]))
  const dh = Math.abs(y(b[1][1]) - y(b[0][1]))
  if (dh <= 0 || availW <= 0 || availH <= 0) return 0
  // Упирается в ширину — прибавки нет.
  if (dw / availW >= dh / availH) return 0
  const roomW = dw > 0 ? Math.log2(availW / dw) : PITCH_ZOOM_BONUS
  return Math.max(0, Math.min(PITCH_ZOOM_BONUS, roomW))
}
