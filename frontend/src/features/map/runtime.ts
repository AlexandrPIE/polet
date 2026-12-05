/**
 * Рабочее состояние карты: что загрузилось, режим 2D/3D, слой, прогресс прорисовки, короткие подсказки.
 * Пишет MapCanvas; читают элементы управления, легенда, HUD, атрибуция. Отдельный стор нужен, чтобы
 * кадры анимации (60 в секунду) не перерисовывали маркеры и панели — только HUD.
 */
import type { Map as MaplibreMap } from 'maplibre-gl'
import { create } from 'zustand'

export type LoadState = 'loading' | 'ok' | 'failed'

export interface MapNotice {
  id: number
  text: string
  tone: 'info' | 'risk'
}

export interface MapRuntime {
  /** WebGL есть и карта создана; `false` — показываем таблицу точек вместо карты. */
  webgl: boolean
  /** Подложка (векторные тайлы и шрифты). */
  basemap: LoadState
  /** Высоты (рельеф и тени). */
  terrain: LoadState
  view3d: boolean
  satellite: boolean
  /** Поворот карты, градусы (для стрелки компаса). */
  bearing: number
  /** Доля прорисовки текущего маршрута 0…1; `null` — маршрута нет. */
  progress: number | null
  /** Короткая подсказка под блоком А/Б («Заявка № 101 снята. Свободный расчёт»), гаснет через 4 с. */
  notice: MapNotice | null
}

export const initialRuntime: MapRuntime = {
  webgl: true,
  basemap: 'loading',
  terrain: 'loading',
  view3d: true,
  satellite: false,
  bearing: 0,
  progress: null,
  notice: null,
}

export const useMapRuntime = create<MapRuntime>()(() => ({ ...initialRuntime }))

export const NOTICE_MS = 4000

let noticeSeq = 0
let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** Показать подсказку под блоком А/Б на 4 с (DESIGN §3.6). */
export function showMapNotice(text: string, tone: MapNotice['tone'] = 'info'): void {
  clearTimeout(noticeTimer)
  const id = ++noticeSeq
  useMapRuntime.setState({ notice: { id, text, tone } })
  noticeTimer = setTimeout(() => {
    if (useMapRuntime.getState().notice?.id === id) useMapRuntime.setState({ notice: null })
  }, NOTICE_MS)
}

// ── Экземпляр карты для элементов управления ─────────────────────────────

let current: MaplibreMap | null = null

export function setCurrentMap(map: MaplibreMap | null): void {
  current = map
}

/** Текущая карта (или `null`, если её нет: нет WebGL, ещё не создана). */
export function getCurrentMap(): MaplibreMap | null {
  return current
}
