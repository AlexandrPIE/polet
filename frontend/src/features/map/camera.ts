/**
 * Камера (ARCHITECTURE §13.3, §13.5): наклон 55°, поворот по азимуту маршрута, вписывание маршрута
 * в свободную область карты — между закреплёнными панелями, под блоком А/Б, мимо легенды и HUD.
 * Легенда и HUD измеряются (их высота меняется: строка маршрута, строки мониторинга при потере связи).
 */
import type { Map as MaplibreMap, PaddingOptions } from 'maplibre-gl'
import type { CameraPadding } from '@/features/workspace/panels'
import { PITCH_3D } from './config'
import { bearingOf, boundsOf, type LngLat } from './geometry'
import type { MapOverlays } from './runtime'

/** Место под элементами свободной области поверх отступов панелей, px. */
export const OVERLAY_ROOM = {
  /** Блок А/Б (56) + метка симуляции (24) + одна плашка под ними (≈ 44) + зазоры. */
  top: 160,
  /** Запас снизу, пока легенда и HUD не измерены (до 5 строк легенды ≈ 130 + атрибуция + зазор). */
  bottom: 168,
  /** Колонка управления картой справа (40) + зазоры. */
  right: 64,
  left: 24,
} as const

/** Зазор между маршрутом и легендой или HUD: радиус маркера базы с кольцом (17) + воздух. */
export const OVERLAY_GAP = 24

/**
 * Отступы камеры без учёта легенды и HUD (их не удалось измерить): свободная область + место под блок А/Б,
 * запас снизу и колонку управления.
 */
export function cameraPaddingFor(p: CameraPadding): Required<PaddingOptions> {
  return {
    top: p.top + OVERLAY_ROOM.top,
    bottom: p.bottom + OVERLAY_ROOM.bottom,
    left: p.left + OVERLAY_ROOM.left,
    right: p.right + OVERLAY_ROOM.right,
  }
}

/**
 * Варианты отступов камеры с учётом измеренных легенды (слева снизу), HUD (справа снизу) и долгих плашек
 * под блоком А/Б (сверху: отступ не меньше постоянного запаса).
 *
 * HUD всегда обходится сверху: маршрут — выше его верхнего края. Легенду можно обойти двумя способами:
 * сверху (отступ снизу до её верха) или сбоку (отступ слева на её ширину, снизу — только до строки легенды
 * и HUD). Первый вариант — основной; второй выгоднее, когда кадр упирается в высоту (наклонный вид,
 * вытянутая легенда мониторинга). Какой из них даёт больший масштаб, решает `fitCoordinates`.
 * Легенда не измерена — один вариант с постоянным запасом снизу, как раньше.
 */
export function paddingCandidates(p: CameraPadding, o: MapOverlays): Required<PaddingOptions>[] {
  const base = cameraPaddingFor(p)
  // Долгая плашка под блоком А/Б («Связь потеряна») может опуститься ниже постоянного запаса сверху.
  const top = Math.max(base.top, o.top != null ? o.top + OVERLAY_GAP : 0)
  const right = base.right
  const hudTop = o.hud ? o.hud.bottom + o.hud.height + OVERLAY_GAP : 0
  if (!o.legend) return [{ ...base, bottom: Math.max(base.bottom, hudTop) }]
  const legendTop = o.legend.bottom + o.legend.height + OVERLAY_GAP
  // Строка легенды и HUD: ниже неё — атрибуция и полоса нижнего листа.
  const row = Math.max(o.legend.bottom, o.hud?.bottom ?? 0) + OVERLAY_GAP
  const above = { top, right, left: base.left, bottom: Math.max(legendTop, hudTop, row) }
  const beside = {
    top,
    right,
    left: Math.max(base.left, p.left + o.legend.width + OVERLAY_GAP),
    bottom: Math.max(hudTop, row),
  }
  return [above, beside]
}

/**
 * Не закрывают ли легенда и HUD кадр, вписанный с отступами `pad`. Нужен, чтобы при росте легенды
 * (потеря связи добавляет строки) вписать маршрут заново, только если он действительно оказался под ней.
 */
export function paddingClearsOverlays(pad: Required<PaddingOptions>, p: CameraPadding, o: MapOverlays): boolean {
  const tol = 1
  if (o.top != null && pad.top + tol < o.top + OVERLAY_GAP) return false
  if (o.hud && pad.bottom + tol < o.hud.bottom + o.hud.height + OVERLAY_GAP) return false
  if (o.legend) {
    const above = pad.bottom + tol >= o.legend.bottom + o.legend.height + OVERLAY_GAP
    const beside = pad.left + tol >= p.left + o.legend.width + OVERLAY_GAP && pad.bottom + tol >= o.legend.bottom + OVERLAY_GAP
    if (!above && !beside) return false
  }
  return true
}

export interface FitOptions {
  padding: CameraPadding
  view3d: boolean
  duration: number
  /** Поворачивать по маршруту (для маршрута — да, для обзора всех точек — нет). */
  alongRoute: boolean
  maxZoom?: number
  /** Измеренные легенда и HUD; без них — постоянный запас снизу. */
  overlays?: MapOverlays
}

/** Чем вписан кадр: отступы и признак, что свободная область меньше отступов (вписано без запаса). */
export interface FitResult {
  padding: Required<PaddingOptions>
  cramped: boolean
}

/** Насколько можно приблизить вписанный кадр в 3D: наклон сжимает высоту кадра на экране. */
const PITCH_ZOOM_BONUS = 0.3

const TIGHT = { top: 12, bottom: 12, left: 12, right: 12 }

/** Вписать линию (или набор точек) в свободную область. Возвращает `null`, если вписывать нечего. */
export function fitCoordinates(map: MaplibreMap, coords: readonly LngLat[], o: FitOptions): FitResult | null {
  const b = boundsOf(coords)
  if (!b) return null
  const bearing = o.view3d && o.alongRoute ? bearingOf(coords) : 0
  const pitch = o.view3d ? PITCH_3D : 0
  const maxZoom = o.maxZoom ?? 12.5
  const canvas = map.getCanvas()
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  // Из вариантов отступов — тот, что даёт больший масштаб. Свободная область может оказаться меньше
  // отступов (узкое окно): тогда вписываем без запаса.
  let best: { padding: Required<PaddingOptions>; center: NonNullable<ReturnType<MaplibreMap['cameraForBounds']>>['center']; zoom: number } | null = null
  for (const pad of paddingCandidates(o.padding, o.overlays ?? { legend: null, hud: null })) {
    if (!(pad.left + pad.right < w - 40 && pad.top + pad.bottom < h - 40)) continue
    // MapLibre 6: `absolutePadding` заменяет текущий отступ карты, а не добавляет к нему.
    // cameraForBounds считает кадр для плоской карты и наклон не учитывает.
    const cam = map.cameraForBounds(b, { padding: pad, absolutePadding: true, bearing, maxZoom })
    if (!cam || cam.zoom === undefined || !cam.center) continue
    // Ничья — первый (основной) вариант.
    if (!best || cam.zoom > best.zoom + 0.01) best = { padding: pad, center: cam.center, zoom: cam.zoom }
  }
  let cramped = false
  if (!best) {
    const cam = map.cameraForBounds(b, { padding: TIGHT, absolutePadding: true, bearing, maxZoom })
    if (!cam || cam.zoom === undefined || !cam.center) return null
    best = { padding: TIGHT, center: cam.center, zoom: cam.zoom }
    cramped = true
  }
  const padding = best.padding
  let zoom = best.zoom
  if (pitch > 0) zoom = Math.min(maxZoom, zoom + pitchZoomBonus(b, zoom, o.alongRoute, w - padding.left - padding.right, h - padding.top - padding.bottom))
  map.easeTo({ center: best.center, zoom, bearing, pitch, padding, duration: o.duration, essential: false })
  return { padding, cramped }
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
