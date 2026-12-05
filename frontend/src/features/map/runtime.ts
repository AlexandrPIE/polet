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

// ── Камера: двигал ли её пользователь после последнего автоматического вписывания ──

let cameraTouched = false

/**
 * Камеру сдвинул пользователь (жест мышью или клавиатурой, кнопки управления, «камера следует за транспортом»).
 * После этого карта не вписывает маршрут заново сама — только по явным событиям (новый маршрут, панели, 2D/3D).
 */
export function markCameraTouched(): void {
  cameraTouched = true
}

/** Камера только что вписана автоматически. */
export function clearCameraTouched(): void {
  cameraTouched = false
}

export function isCameraTouched(): boolean {
  return cameraTouched
}

// ── Элементы свободной области, которые нельзя закрывать маршрутом: легенда, HUD, плашки сверху ──

/** `top` — плашка под блоком А/Б, которая держится долго (например, «Связь потеряна»); их может быть несколько. */
export type MapOverlayKind = 'legend' | 'hud' | 'top'

/** Размер элемента и его отступ от нижнего края карты, px. */
export interface OverlayBox {
  width: number
  height: number
  /** От нижнего края карты до нижнего края элемента. */
  bottom: number
}

export interface MapOverlays {
  legend: OverlayBox | null
  hud: OverlayBox | null
  /** Нижний край самой низкой плашки сверху, px от верхнего края карты; `null` — плашек нет. */
  top?: number | null
}

const overlayEls = new Map<HTMLElement, MapOverlayKind>()
const overlayListeners = new Set<() => void>()

function notifyOverlays(): void {
  for (const fn of overlayListeners) fn()
}

function overlayRef(kind: MapOverlayKind): (el: HTMLElement | null) => (() => void) | void {
  return (el) => {
    if (!el) return
    overlayEls.set(el, kind)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(notifyOverlays)
    ro?.observe(el)
    notifyOverlays()
    return () => {
      ro?.disconnect()
      overlayEls.delete(el)
      notifyOverlays()
    }
  }
}

/** Ref легенды, HUD и долгих плашек сверху: карта измеряет их при вписывании и следит за их размером. */
export const legendOverlayRef = overlayRef('legend')
export const hudOverlayRef = overlayRef('hud')
export const topOverlayRef = overlayRef('top')

/** Изменился размер легенды, HUD или плашки (появилась строка, сменился текст). Возвращает отписку. */
export function subscribeMapOverlays(fn: () => void): () => void {
  overlayListeners.add(fn)
  return () => {
    overlayListeners.delete(fn)
  }
}

function visibleRect(el: HTMLElement): DOMRect | null {
  if (!el.isConnected) return null
  const r = el.getBoundingClientRect()
  return r.width === 0 && r.height === 0 ? null : r
}

/**
 * Измерить легенду, HUD и плашки сверху относительно холста карты. Горизонтальное положение не берётся из DOM:
 * свободная область анимирует `left/right` при закреплении панелей, поэтому место по горизонтали
 * считается от целевых отступов камеры (легенда прижата к левому краю свободной области).
 */
export function measureMapOverlays(canvas: HTMLElement): MapOverlays {
  const c = canvas.getBoundingClientRect()
  const out: MapOverlays = { legend: null, hud: null, top: null }
  for (const [el, kind] of overlayEls) {
    const r = visibleRect(el)
    if (!r) continue
    if (kind === 'top') out.top = Math.max(out.top ?? 0, r.bottom - c.top)
    else out[kind] = { width: r.width, height: r.height, bottom: Math.max(0, c.bottom - r.bottom) }
  }
  return out
}

/** Прямоугольники легенды, HUD и плашек на экране относительно холста (для подписей маркеров). */
export function overlayRects(canvas: HTMLElement): { left: number; top: number; right: number; bottom: number }[] {
  const c = canvas.getBoundingClientRect()
  const out: { left: number; top: number; right: number; bottom: number }[] = []
  for (const el of overlayEls.keys()) {
    const r = visibleRect(el)
    if (r) out.push({ left: r.left - c.left, top: r.top - c.top, right: r.right - c.left, bottom: r.bottom - c.top })
  }
  return out
}
