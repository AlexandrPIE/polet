import { describe, expect, it } from 'vitest'
import { attributionFor, readMapTilerKey, selectMapSources } from './config'
import { readMapPalette } from './palette'
import { buildMapStyle } from './style/dusk'

describe('выбор источников карты (§13.3)', () => {
  it('без ключа — открытые источники, спутника нет', () => {
    for (const key of [undefined, null, '', '   ']) {
      const s = selectMapSources(key)
      expect(s.provider).toBe('open')
      expect(s.vector.url).toBe('https://tiles.openfreemap.org/planet')
      expect(s.dem.tiles).toEqual(['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'])
      expect(s.dem.url).toBeUndefined()
      expect(s.dem.encoding).toBe('terrarium')
      expect(s.glyphs).toBe('https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf')
      expect(s.satellite).toBeNull()
      expect(JSON.stringify(s)).not.toContain('maptiler')
    }
  })

  it('с ключом — MapTiler: векторные тайлы, высоты в кодировке mapbox, шрифты и спутник', () => {
    const s = selectMapSources('TESTKEY')
    expect(s.provider).toBe('maptiler')
    expect(s.vector.url).toBe('https://api.maptiler.com/tiles/v3/tiles.json?key=TESTKEY')
    expect(s.dem.url).toBe('https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?key=TESTKEY')
    expect(s.dem.encoding).toBe('mapbox')
    expect(s.glyphs).toBe('https://api.maptiler.com/fonts/{fontstack}/{range}.pbf?key=TESTKEY')
    expect(s.satellite).toEqual({ url: 'https://api.maptiler.com/tiles/satellite-v2/tiles.json?key=TESTKEY' })
  })

  it('ключ кодируется в адресе и обрезается по краям', () => {
    const s = selectMapSources('  a b&c ')
    expect(s.vector.url).toBe('https://api.maptiler.com/tiles/v3/tiles.json?key=a%20b%26c')
  })

  it('ключ читается из окружения сборки', () => {
    expect(readMapTilerKey({})).toBeNull()
    expect(readMapTilerKey({ VITE_MAPTILER_KEY: '' })).toBeNull()
    expect(readMapTilerKey({ VITE_MAPTILER_KEY: ' k1 ' })).toBe('k1')
  })
})

describe('атрибуция активных источников', () => {
  it('OpenStreetMap всегда; подложка и высоты — пока работают', () => {
    const open = selectMapSources(null)
    const texts = (a: ReturnType<typeof attributionFor>) => a.map((i) => i.text)
    expect(texts(attributionFor(open, { basemap: true, terrain: true, satellite: false }))).toEqual([
      '© OpenStreetMap contributors',
      'OpenFreeMap',
      '© OpenMapTiles',
      'высоты: Mapzen Terrain Tiles',
    ])
    // Нет подложки и высот (без сети): маршруты и координаты — из OSM, атрибуция остаётся
    expect(texts(attributionFor(open, { basemap: false, terrain: false, satellite: false }))).toEqual([
      '© OpenStreetMap contributors',
    ])
  })

  it('с ключом: MapTiler один раз, даже со спутником', () => {
    const mt = selectMapSources('k')
    const items = attributionFor(mt, { basemap: true, terrain: true, satellite: true })
    expect(items.filter((i) => i.text === '© MapTiler')).toHaveLength(1)
    expect(items.map((i) => i.text)).toContain('высоты: © MapTiler')
  })
})

describe('стиль «Сумерки»', () => {
  const palette = readMapPalette((name) => `var(${name})`)

  it('с подложкой и высотами: векторный источник, два источника высот, тени рельефа, небо, наши слои', () => {
    const style = buildMapStyle({ sources: selectMapSources(null), palette, basemap: true, dem: true, satellite: false })
    expect(Object.keys(style.sources)).toEqual(
      expect.arrayContaining(['basemap', 'terrain-dem', 'hillshade-dem', 'polet-zones', 'polet-road', 'polet-air']),
    )
    expect(style.sources['terrain-dem']).toMatchObject({ type: 'raster-dem', encoding: 'terrarium' })
    const ids = style.layers.map((l) => l.id)
    expect(ids[0]).toBe('background')
    expect(ids).toContain('hillshade')
    // Наши линии — под подписями
    expect(ids.indexOf('polet-air-line')).toBeLessThan(ids.indexOf('label-place'))
    expect(style.sky?.['sky-color']).toBe('var(--map-sky-top)')
    expect(style.glyphs).toContain('openfreemap')
    expect(style.sources).not.toHaveProperty('satellite')
  })

  it('отказ подложки: однотонный фон и наши слои, без векторного источника и шрифтов', () => {
    const style = buildMapStyle({ sources: selectMapSources(null), palette, basemap: false, dem: true, satellite: false })
    expect(style.sources).not.toHaveProperty('basemap')
    expect(style.glyphs).toBeUndefined()
    expect(style.layers.every((l) => !('source' in l) || l.source !== 'basemap')).toBe(true)
    expect(style.layers.find((l) => l.id === 'background')).toMatchObject({ paint: { 'background-color': 'var(--map-land)' } })
    expect(style.layers.map((l) => l.id)).toContain('polet-road-line')
  })

  it('отказ высот: без источников высот и теней', () => {
    const style = buildMapStyle({ sources: selectMapSources(null), palette, basemap: true, dem: false, satellite: false })
    expect(style.sources).not.toHaveProperty('terrain-dem')
    expect(style.layers.map((l) => l.id)).not.toContain('hillshade')
  })

  it('спутник — только при ключе', () => {
    const open = buildMapStyle({ sources: selectMapSources(null), palette, basemap: true, dem: true, satellite: true })
    expect(open.sources).not.toHaveProperty('satellite')
    const mt = buildMapStyle({ sources: selectMapSources('k'), palette, basemap: true, dem: true, satellite: true })
    expect(mt.sources['satellite']).toMatchObject({ type: 'raster', url: expect.stringContaining('satellite-v2') })
    expect(mt.sources['terrain-dem']).toMatchObject({ encoding: 'mapbox', url: expect.stringContaining('terrain-rgb-v2') })
  })
})
