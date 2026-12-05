/**
 * Источники и постоянные карты (ARCHITECTURE §13.3).
 *
 * Выбор источников — по наличию `VITE_MAPTILER_KEY`:
 *  - без ключа (по умолчанию) — открытые источники: OpenFreeMap (векторные тайлы и шрифты, схема OpenMapTiles)
 *    и Terrain Tiles на AWS (высоты, кодировка terrarium); спутника нет;
 *  - с ключом — MapTiler: векторные тайлы, высоты terrain-rgb-v2 (кодировка mapbox), шрифты и спутник.
 * Обе группы отдают одну схему OpenMapTiles, поэтому стиль «Сумерки» (style/dusk.ts) общий.
 *
 * Ключ — клиентский, его кладёт в `frontend/.env.local` владелец проекта. Здесь он только читается.
 */
import { DURATION } from '@/shared/lib/motion'

/** Вертикальный масштаб рельефа: перепад в районе 300–575 м без увеличения не читается (DESIGN §4.1). */
export const TERRAIN_EXAGGERATION = 3
/** Наклон камеры в 3D (DESIGN §4.1). */
export const PITCH_3D = 55
export const MAX_PITCH = 75
/** Облёт камеры к маршруту и прорисовка линии, мс (токены --dur-camera, --dur-route). */
export const CAMERA_MS = DURATION.camera
export const ROUTE_ANIMATION_MS = DURATION.route

/** Начальный вид — район месторождения (база снабжения и площадки вокруг неё). */
export const INITIAL_VIEW = {
  longitude: 111.67,
  latitude: 60.36,
  zoom: 8.0,
  pitch: PITCH_3D,
  bearing: 0,
} as const

/** Ограничение карты районом месторождения с запасом: чтобы нельзя было «потерять» карту. */
export const MAX_BOUNDS: [number, number, number, number] = [108.5, 58.8, 115.0, 61.9]
export const MIN_ZOOM = 6.5
export const MAX_ZOOM = 16

/** Id источников в стиле. Наши слои — `polet-*` (features/map/layers.ts). */
export const SOURCE = {
  basemap: 'basemap',
  terrain: 'terrain-dem',
  hillshade: 'hillshade-dem',
  satellite: 'satellite',
} as const

export type MapProvider = 'open' | 'maptiler'
export type DemEncoding = 'terrarium' | 'mapbox'

export interface AttributionItem {
  id: string
  text: string
  href: string
}

export interface MapSources {
  provider: MapProvider
  /** Векторные тайлы, схема OpenMapTiles: адрес TileJSON. */
  vector: { url: string }
  /** Высоты (`raster-dem`): либо TileJSON (`url`), либо шаблон тайлов (`tiles`). */
  dem: { url?: string; tiles?: string[]; encoding: DemEncoding; tileSize: number; maxzoom: number }
  /** Шаблон адреса шрифтов подписей. */
  glyphs: string
  /** Шрифт подписей (в обоих наборах есть Noto Sans). */
  font: string
  /** Спутник: TileJSON растровых тайлов. Без ключа — `null`, пункт «Спутник» неактивен. */
  satellite: { url: string } | null
  attribution: {
    basemap: AttributionItem[]
    elevation: AttributionItem
    satellite: AttributionItem | null
  }
}

export const ATTRIBUTION_OSM: AttributionItem = {
  id: 'osm',
  text: '© OpenStreetMap contributors',
  href: 'https://www.openstreetmap.org/copyright',
}

const OPENFREEMAP: AttributionItem = { id: 'openfreemap', text: 'OpenFreeMap', href: 'https://openfreemap.org' }
const OPENMAPTILES: AttributionItem = { id: 'openmaptiles', text: '© OpenMapTiles', href: 'https://www.openmaptiles.org/' }
const MAPTILER: AttributionItem = { id: 'maptiler', text: '© MapTiler', href: 'https://www.maptiler.com/copyright/' }
const TERRAIN_TILES: AttributionItem = {
  id: 'terrain-tiles',
  text: 'высоты: Mapzen Terrain Tiles',
  href: 'https://registry.opendata.aws/terrain-tiles/',
}
const MAPTILER_TERRAIN: AttributionItem = { id: 'maptiler-terrain', text: 'высоты: © MapTiler', href: 'https://www.maptiler.com/copyright/' }

/** Ключ MapTiler из окружения сборки; пустая строка или пробелы — ключа нет. */
export function readMapTilerKey(env: { VITE_MAPTILER_KEY?: string | undefined } = import.meta.env): string | null {
  const key = env.VITE_MAPTILER_KEY?.trim()
  return key ? key : null
}

/** Набор источников по наличию ключа MapTiler (ARCHITECTURE §13.3, таблица источников). */
export function selectMapSources(key: string | null | undefined): MapSources {
  const k = key?.trim()
  if (!k) {
    return {
      provider: 'open',
      vector: { url: 'https://tiles.openfreemap.org/planet' },
      dem: {
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 15,
      },
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      font: 'Noto Sans Regular',
      satellite: null,
      attribution: { basemap: [OPENFREEMAP, OPENMAPTILES], elevation: TERRAIN_TILES, satellite: null },
    }
  }
  const q = `key=${encodeURIComponent(k)}`
  return {
    provider: 'maptiler',
    vector: { url: `https://api.maptiler.com/tiles/v3/tiles.json?${q}` },
    dem: {
      url: `https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?${q}`,
      encoding: 'mapbox',
      tileSize: 512,
      maxzoom: 14,
    },
    glyphs: `https://api.maptiler.com/fonts/{fontstack}/{range}.pbf?${q}`,
    font: 'Noto Sans Regular',
    satellite: { url: `https://api.maptiler.com/tiles/satellite-v2/tiles.json?${q}` },
    attribution: { basemap: [MAPTILER, OPENMAPTILES], elevation: MAPTILER_TERRAIN, satellite: MAPTILER },
  }
}

/** Состояние слоёв карты, от которого зависит строка атрибуции. */
export interface ActiveLayers {
  basemap: boolean
  terrain: boolean
  satellite: boolean
}

/**
 * Тексты атрибуции активных источников. OpenStreetMap — всегда: координаты точек и дороги взяты из OSM,
 * даже если подложка не загрузилась.
 */
export function attributionFor(sources: MapSources, active: ActiveLayers): AttributionItem[] {
  const items: AttributionItem[] = [ATTRIBUTION_OSM]
  if (active.basemap) items.push(...sources.attribution.basemap)
  if (active.satellite && sources.attribution.satellite) items.push(sources.attribution.satellite)
  if (active.terrain) items.push(sources.attribution.elevation)
  // Один источник — одна запись (MapTiler может прийти и от подложки, и от спутника).
  return items.filter((item, i) => items.findIndex((o) => o.id === item.id) === i)
}

/** Минимальная проверка WebGL до создания карты (отказ «Нет WebGL», §13.3). */
export function hasWebGL(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'))
  } catch {
    return false
  }
}
