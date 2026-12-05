/**
 * Наши слои поверх стиля (ARCHITECTURE §13.3): GeoJSON-источники `polet-*`.
 * Зоны без связи, дорожный и воздушный маршрут. Все линии — слои `line`: при включённом рельефе
 * MapLibre накладывает их на рельеф (уровень 3D A — маршруты лежат на рельефе).
 * Точки и маркер транспорта — HTML-маркеры (markers/), не слои.
 *
 * Слои уровня B (коридор) и симуляции добавляют задачи T3A/T3C своими файлами `layers/*`.
 */
import type { FeatureCollection, Geometry } from 'geojson'
import type { LayerSpecification, Map as MaplibreMap, SourceSpecification } from 'maplibre-gl'
import type { MapPalette } from './palette'

export const OVERLAY = {
  zones: 'polet-zones',
  road: 'polet-road',
  air: 'polet-air',
  airAlt: 'polet-air-alt',
} as const

/** Слой нажатия по неактивной ветке маршрута дрона (широкая прозрачная линия). */
export const AIR_ALT_HIT_LAYER = 'polet-air-alt-hit'

export type OverlaySourceId = (typeof OVERLAY)[keyof typeof OVERLAY]

export const HATCH_IMAGE = 'polet-hatch'

export const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] }

export function overlaySources(): Record<OverlaySourceId, SourceSpecification> {
  return {
    [OVERLAY.zones]: { type: 'geojson', data: EMPTY_FC },
    [OVERLAY.road]: { type: 'geojson', data: EMPTY_FC },
    [OVERLAY.air]: { type: 'geojson', data: EMPTY_FC },
    [OVERLAY.airAlt]: { type: 'geojson', data: EMPTY_FC },
  }
}

export function overlayLayers(p: MapPalette): LayerSpecification[] {
  const modeColor = ['match', ['get', 'mode'], 'helicopter', p.modeHeli, p.modeDrone] as unknown as string
  return [
    { id: 'polet-zones-fill', type: 'fill', source: OVERLAY.zones, paint: { 'fill-color': p.zoneFill } },
    { id: 'polet-zones-hatch', type: 'fill', source: OVERLAY.zones, paint: { 'fill-pattern': HATCH_IMAGE } },
    {
      id: 'polet-zones-line',
      type: 'line',
      source: OVERLAY.zones,
      paint: { 'line-color': p.zoneLine, 'line-width': 1.4, 'line-dasharray': [3, 3] },
    },
    // Дорожный маршрут: светлая сплошная линия с тёмной подложкой (DESIGN §4.2).
    {
      id: 'polet-road-casing',
      type: 'line',
      source: OVERLAY.road,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.gray900, 'line-width': 8, 'line-opacity': 0.75 },
    },
    {
      id: 'polet-road-line',
      type: 'line',
      source: OVERLAY.road,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.modeCar, 'line-width': 3.6 },
    },
    // Неактивная ветка маршрута дрона: серый пунктир под активной; широкий прозрачный слой ловит нажатие.
    {
      id: 'polet-air-alt-casing',
      type: 'line',
      source: OVERLAY.airAlt,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.gray900, 'line-width': 6, 'line-opacity': 0.45 },
    },
    {
      id: 'polet-air-alt-line',
      type: 'line',
      source: OVERLAY.airAlt,
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': p.routeInactive, 'line-width': 3.2, 'line-dasharray': [2.6, 1.6] },
    },
    {
      id: AIR_ALT_HIT_LAYER,
      type: 'line',
      source: OVERLAY.airAlt,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.routeInactive, 'line-width': 22, 'line-opacity': 0 },
    },
    // Воздушный маршрут уровня A: свечение и пунктир цвета транспорта, на рельефе.
    {
      id: 'polet-air-glow',
      type: 'line',
      source: OVERLAY.air,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': modeColor, 'line-width': 12, 'line-blur': 8, 'line-opacity': 0.55 },
    },
    {
      id: 'polet-air-line',
      type: 'line',
      source: OVERLAY.air,
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': modeColor, 'line-width': 3.6, 'line-dasharray': [2.6, 1.6] },
    },
  ]
}

/** Положить данные в наш источник, если он есть в текущем стиле. */
export function setOverlayData(map: MaplibreMap, id: OverlaySourceId, data: FeatureCollection<Geometry | null> | FeatureCollection): void {
  const source = map.getSource(id)
  if (source && 'setData' in source && typeof source.setData === 'function') {
    ;(source as unknown as { setData: (d: unknown) => void }).setData(data)
    markDrapedStale(map, id)
  }
}

/*
 * Обход ошибки MapLibre GL 6.21: при включённом рельефе линии и заливки рисуются в текстуры тайлов рельефа,
 * а кэш этих текстур сбрасывается по ревизии состояния объектов (feature-state), смене тайлов или масштаба —
 * но не по `setData`. Новые данные источника без смены масштаба на карте не появлялись: маршрут, зоны
 * и анимация построения линии оставались невидимыми. Когда тайлы с новыми данными загрузились,
 * поднимаем ревизию: меняем состояние служебного объекта, которого в данных нет.
 */
const DRAPE_REFRESH_FEATURE = 'polet-drape-refresh'
const staleDraped = new WeakMap<MaplibreMap, Set<string>>()
let drapeRevision = 0

function markDrapedStale(map: MaplibreMap, id: OverlaySourceId): void {
  const stale = staleDraped.get(map) ?? new Set<string>()
  stale.add(id)
  staleDraped.set(map, stale)
}

/** Вызывать из `sourcedata`: тайлы нашего источника с новыми данными загружены — перерисовать текстуры рельефа. */
export function refreshDrapedOverlay(map: MaplibreMap, e: { sourceId: string; isSourceLoaded?: boolean; tile?: unknown }): void {
  const stale = staleDraped.get(map)
  if (!stale?.has(e.sourceId) || !e.tile || !e.isSourceLoaded) return
  stale.delete(e.sourceId)
  map.setFeatureState({ source: e.sourceId, id: DRAPE_REFRESH_FEATURE }, { revision: ++drapeRevision })
}

/** Штриховка зон без связи: изображение 8×8 с диагональю цвета `--map-zone-hatch`. */
export function addHatchImage(map: MaplibreMap, color: string): void {
  if (map.hasImage(HATCH_IMAGE)) return
  const size = 8
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.beginPath()
  // Диагональ и её продолжения на краях — чтобы узор стыковался без разрывов.
  ctx.moveTo(-2, size + 2)
  ctx.lineTo(size + 2, -2)
  ctx.moveTo(-2, 2)
  ctx.lineTo(2, -2)
  ctx.moveTo(size - 2, size + 2)
  ctx.lineTo(size + 2, size - 2)
  ctx.stroke()
  const image = ctx.getImageData(0, 0, size, size)
  map.addImage(HATCH_IMAGE, { width: size, height: size, data: new Uint8Array(image.data.buffer) })
}
