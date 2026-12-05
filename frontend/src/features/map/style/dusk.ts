/**
 * Стиль «Сумерки» (DESIGN §4.1, ARCHITECTURE §13.3): собственный серо-синий стиль MapLibre
 * из палитры DESIGN §5.2. Обе группы источников (открытые и MapTiler) отдают схему OpenMapTiles,
 * поэтому слои общие: фон, растительность, вода, дороги, подписи, тени рельефа, небо.
 *
 * Стиль собирается функцией от состояния карты:
 *  - `basemap: false` — подложка не загрузилась: остаётся однотонный фон `--map-land` (отказ §13.3);
 *  - `dem: false` — высоты не загрузились: нет теней рельефа (рельеф выключается отдельно, setTerrain(null));
 *  - `satellite: true` — спутниковый слой под дорогами и подписями (только при ключе MapTiler).
 * Наши слои (`polet-*`) входят в стиль сразу, с пустыми данными: при смене стиля они не теряются,
 * а данные в них заново кладёт карта после `style.load`.
 */
import type { LayerSpecification, SourceSpecification, StyleSpecification } from 'maplibre-gl'
import { SOURCE, type MapSources } from '../config'
import { overlayLayers, overlaySources } from '../layers'
import type { MapPalette } from '../palette'

export interface MapStyleOptions {
  sources: MapSources
  palette: MapPalette
  basemap: boolean
  dem: boolean
  satellite: boolean
}

/** Id первого слоя подписей: наши слои встают под него, чтобы подписи оставались читаемыми. */
export const LABELS_BEFORE_ID = 'label-water'

const NAME: ['coalesce', ['get', string], ['get', string]] = ['coalesce', ['get', 'name:ru'], ['get', 'name']]

export function buildMapStyle({ sources, palette: p, basemap, dem, satellite }: MapStyleOptions): StyleSpecification {
  const styleSources: Record<string, SourceSpecification> = { ...overlaySources() }
  const base: LayerSpecification[] = [{ id: 'background', type: 'background', paint: { 'background-color': p.land } }]
  const fills: LayerSpecification[] = []
  const lines: LayerSpecification[] = []
  const labels: LayerSpecification[] = []
  const withSatellite = satellite && sources.satellite !== null

  if (basemap) {
    styleSources[SOURCE.basemap] = { type: 'vector', url: sources.vector.url }
    const v = { source: SOURCE.basemap }
    fills.push(
      {
        id: 'landcover-wood',
        type: 'fill',
        ...v,
        'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['wood', 'forest']]],
        paint: { 'fill-color': p.wood, 'fill-opacity': withSatellite ? 0 : 0.9 },
      },
      {
        id: 'landcover-wetland',
        type: 'fill',
        ...v,
        'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['wetland', 'grass']]],
        paint: { 'fill-color': p.wood, 'fill-opacity': withSatellite ? 0 : 0.45 },
      },
      {
        id: 'water',
        type: 'fill',
        ...v,
        'source-layer': 'water',
        paint: { 'fill-color': p.water, 'fill-opacity': withSatellite ? 0 : 1 },
      },
    )
    lines.push(
      {
        id: 'waterway',
        type: 'line',
        ...v,
        'source-layer': 'waterway',
        paint: {
          'line-color': p.waterLine,
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 13, 2.2],
          'line-opacity': 0.85,
        },
      },
      {
        id: 'road-minor',
        type: 'line',
        ...v,
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track', 'tertiary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': p.road,
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 14, 2.2],
          'line-opacity': 0.7,
        },
      },
      {
        id: 'road-major',
        type: 'line',
        ...v,
        'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': p.roadMajor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.8, 14, 3.4],
          'line-opacity': 0.85,
        },
      },
    )
    labels.push(
      {
        id: LABELS_BEFORE_ID,
        type: 'symbol',
        ...v,
        'source-layer': 'water_name',
        layout: { 'text-field': NAME, 'text-font': [sources.font], 'text-size': 11, 'text-letter-spacing': 0.05 },
        paint: { 'text-color': p.label, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.2, 'text-opacity': 0.8 },
      },
      {
        id: 'label-place',
        type: 'symbol',
        ...v,
        'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet', 'locality']]],
        layout: {
          'text-field': NAME,
          'text-font': [sources.font],
          'text-size': ['match', ['get', 'class'], ['city', 'town'], 13, 11],
          'text-max-width': 8,
        },
        paint: { 'text-color': p.label, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.4 },
      },
    )
  }

  if (withSatellite && sources.satellite) {
    styleSources[SOURCE.satellite] = { type: 'raster', url: sources.satellite.url, tileSize: 256 }
    // Спутник — над фоном и заливками, под тенями рельефа, дорогами и подписями.
    fills.push({ id: 'satellite', type: 'raster', source: SOURCE.satellite, paint: { 'raster-opacity': 1 } })
  }

  const shade: LayerSpecification[] = []
  if (dem) {
    const demSource = (): SourceSpecification => ({
      type: 'raster-dem',
      ...(sources.dem.url ? { url: sources.dem.url } : { tiles: sources.dem.tiles }),
      encoding: sources.dem.encoding,
      tileSize: sources.dem.tileSize,
      maxzoom: sources.dem.maxzoom,
    })
    // Два источника с одними тайлами: так рекомендует MapLibre для рельефа и теней одновременно.
    styleSources[SOURCE.terrain] = demSource()
    styleSources[SOURCE.hillshade] = demSource()
    shade.push({
      id: 'hillshade',
      type: 'hillshade',
      source: SOURCE.hillshade,
      paint: {
        'hillshade-shadow-color': p.shade,
        'hillshade-highlight-color': p.light,
        'hillshade-accent-color': p.shade,
        'hillshade-exaggeration': withSatellite ? 0.25 : 0.55,
        'hillshade-illumination-direction': 315,
      },
    })
  }

  return {
    version: 8,
    name: 'Pilot · Сумерки',
    ...(basemap ? { glyphs: sources.glyphs } : {}),
    sky: {
      'sky-color': p.skyTop,
      'horizon-color': p.skyHorizon,
      'fog-color': p.skyHorizon,
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.55,
      'atmosphere-blend': 0,
    },
    sources: styleSources,
    layers: [...base, ...fills, ...shade, ...lines, ...overlayLayers(p), ...labels],
  }
}
