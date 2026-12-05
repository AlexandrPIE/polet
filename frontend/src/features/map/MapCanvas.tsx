/**
 * Карта MapLibre во весь экран (ARCHITECTURE §13.3–13.5).
 *
 *  - Стиль «Сумерки» собирается из палитры; при отказе подложки или высот стиль пересобирается без них.
 *  - Рельеф ×3 (`setTerrain`), тени рельефа, небо. 2D: наклон 0, поворот 0, рельеф выключен.
 *  - Наши слои — зоны без связи, дорожный и воздушный маршрут; данные кладутся в GeoJSON-источники.
 *  - Прорисовка маршрута: один раз на смену ключа анимации (§13.4), 2 с; камера сначала облетает к маршруту,
 *    во время прорисовки стоит. При prefers-reduced-motion — сразу конечное состояние.
 *  - Своя геометрия (симуляция): без прорисовки; новая линия один раз вписывается в кадр.
 *  - Отступы камеры — под закреплённые панели (`subscribeCameraPadding`); peek их не меняет. Легенда и HUD
 *    измеряются при каждом вписывании; если они выросли и закрыли маршрут, а камеру пользователь не трогал, —
 *    маршрут вписывается заново.
 */
import { Map as MapGL, Marker, type MapRef } from '@vis.gl/react-maplibre'
import type { FeatureCollection } from 'geojson'
import type { ErrorEvent as MaplibreErrorEvent, Map as MaplibreMap, MapSourceDataEvent, Marker as MaplibreMarker } from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import type { Point, Reference } from '@/api/queries'
import { subscribeCameraPadding, useCameraPadding } from '@/features/workspace/panels'
import { formatDistance } from '@/shared/lib/format'
import { motionDuration, useReducedMotion } from '@/shared/lib/motion'
import { customGeometryKey, playRouteAnimation, routeAnimationKey, shouldAnimate, shouldFitCustom, type RouteAnimation } from './animation'
import { fitCoordinates, paddingClearsOverlays, type FitResult } from './camera'
import {
  CAMERA_MS,
  INITIAL_VIEW,
  MAX_BOUNDS,
  MAX_PITCH,
  MAX_ZOOM,
  MIN_ZOOM,
  readMapTilerKey,
  ROUTE_ANIMATION_MS,
  selectMapSources,
  SOURCE,
  TERRAIN_EXAGGERATION,
} from './config'
import { pointAtFraction, sliceLineByFraction, type LngLat } from './geometry'
import { useLabelSide } from './labels'
import { addHatchImage, AIR_ALT_HIT_LAYER, EMPTY_FC, HATCH_IMAGE, OVERLAY, refreshDrapedOverlay, setOverlayData, type OverlaySourceId } from './layers'
import { maplibregl } from './maplibre'
import { BranchLabel, PlannedMarker, PointMarker, RouteVehicleMarker, VehicleMarker, ZoneLabel } from './markers'
import { readMapPalette } from './palette'
import type { SceneRoute } from './route'
import {
  clearCameraTouched,
  getCurrentMap,
  isCameraTouched,
  markCameraTouched,
  measureMapOverlays,
  setCurrentMap,
  subscribeMapOverlays,
  useMapRuntime,
} from './runtime'
import type { ResolvedScene } from './scene'
import { buildMapStyle } from './style/dusk'

type Overlay = Record<OverlaySourceId, FeatureCollection>

function lineFC(coords: LngLat[] | null, props: Record<string, unknown> = {}): FeatureCollection {
  if (!coords || coords.length < 2) return EMPTY_FC
  return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } }] }
}

function zonesFC(reference: Reference | undefined): FeatureCollection {
  if (!reference) return EMPTY_FC
  return {
    type: 'FeatureCollection',
    features: reference.comm_zones.map((z) => ({ type: 'Feature', properties: { id: z.id }, geometry: z.geometry })),
  }
}

export interface MapCanvasProps {
  reference: Reference | undefined
  scene: ResolvedScene
  route: SceneRoute
  /** Карта не создалась (нет WebGL, ошибка контекста). */
  onFatal: () => void
}

export function MapCanvas({ reference, scene, route, onFatal }: MapCanvasProps) {
  const mapRef = useRef<MapRef>(null)
  const [map, setMap] = useState<MaplibreMap | null>(null)
  const sources = useMemo(() => selectMapSources(readMapTilerKey()), [])
  const palette = useMemo(() => readMapPalette(), [])
  const { basemap, terrain, view3d, satellite } = useMapRuntime(
    useShallow((s) => ({ basemap: s.basemap, terrain: s.terrain, view3d: s.view3d, satellite: s.satellite })),
  )
  const style = useMemo(
    () => buildMapStyle({ sources, palette, basemap: basemap !== 'failed', dem: terrain !== 'failed', satellite }),
    [sources, palette, basemap, terrain, satellite],
  )
  const reduced = useReducedMotion()
  const padding = useCameraPadding()

  // ── Данные наших слоёв (переживают пересборку стиля) ──
  const overlay = useRef<Overlay>({
    [OVERLAY.zones]: EMPTY_FC,
    [OVERLAY.road]: EMPTY_FC,
    [OVERLAY.air]: EMPTY_FC,
    [OVERLAY.airAlt]: EMPTY_FC,
  })
  const push = (id: OverlaySourceId, fc: FeatureCollection) => {
    overlay.current[id] = fc
    const m = mapRef.current?.getMap()
    // Источника может ещё не быть (стиль пересобирается) — тогда данные положит onStyleReady.
    if (m) setOverlayData(m, id, fc)
  }

  // Последние значения для обработчиков событий карты.
  const latest = useRef({ view3d, terrain, palette })
  latest.current = { view3d, terrain, palette }

  function applyTerrain(m: MaplibreMap) {
    const { view3d: v3, terrain: t } = latest.current
    const want = v3 && t !== 'failed' && Boolean(m.getSource(SOURCE.terrain))
    const has = Boolean(m.getTerrain())
    if (want && !has) m.setTerrain({ source: SOURCE.terrain, exaggeration: TERRAIN_EXAGGERATION })
    if (!want && has) m.setTerrain(null)
  }

  function onStyleReady(m: MaplibreMap) {
    addHatchImage(m, latest.current.palette.zoneHatch)
    applyTerrain(m)
    for (const id of Object.values(OVERLAY)) setOverlayData(m, id, overlay.current[id])
  }

  // ── Отказы источников (§13.3) ──
  const loaded = useRef({ basemap: false, dem: false })
  function onSourceData(e: MapSourceDataEvent) {
    const m = mapRef.current?.getMap()
    if (m) refreshDrapedOverlay(m, e)
    if (!('tile' in e) || !e.tile) return
    const rt = useMapRuntime.getState()
    if (e.sourceId === SOURCE.basemap) {
      loaded.current.basemap = true
      if (rt.basemap === 'loading') useMapRuntime.setState({ basemap: 'ok' })
    }
    if (e.sourceId === SOURCE.terrain || e.sourceId === SOURCE.hillshade) {
      loaded.current.dem = true
      if (rt.terrain === 'loading') useMapRuntime.setState({ terrain: 'ok' })
    }
  }
  function onError(e: MaplibreErrorEvent & { sourceId?: string }) {
    const rt = useMapRuntime.getState()
    if (e.sourceId === SOURCE.basemap && !loaded.current.basemap && rt.basemap !== 'failed') {
      // Подложка не загрузилась ни одним тайлом — однотонный фон, наши слои остаются.
      useMapRuntime.setState({ basemap: 'failed' })
    } else if ((e.sourceId === SOURCE.terrain || e.sourceId === SOURCE.hillshade) && !loaded.current.dem && rt.terrain !== 'failed') {
      // Высоты не загрузились — рельеф выключается, карта плоская с наклоном.
      mapRef.current?.getMap().setTerrain(null)
      useMapRuntime.setState({ terrain: 'failed' })
    } else if (e.sourceId === SOURCE.satellite && rt.satellite) {
      useMapRuntime.setState({ satellite: false })
    } else if (!e.sourceId && e.error && /webgl|context/i.test(String(e.error.message))) {
      onFatal()
    } else if (import.meta.env.DEV) {
      console.warn('[map]', e.sourceId ?? '', e.error?.message ?? e)
    }
  }

  // Карта создана
  function onLoad(m: MaplibreMap) {
    setCurrentMap(m)
    m.getCanvas().setAttribute('aria-label', 'Карта месторождения: точки, маршрут, зоны без связи')
    m.on('style.load', () => onStyleReady(m))
    m.on('styleimagemissing', (e: { id: string }) => {
      if (e.id === HATCH_IMAGE) addHatchImage(m, latest.current.palette.zoneHatch)
    })
    m.on('rotate', () => useMapRuntime.setState({ bearing: m.getBearing() }))
    // Жест пользователя (мышь, колесо, клавиатура): дальше карта сама кадр не перевписывает.
    m.on('movestart', (e: { originalEvent?: Event }) => {
      if (e.originalEvent) markCameraTouched()
    })
    m.on('webglcontextlost', () => onFatal())
    // Нажатие по серой ветке маршрута дрона выбирает её (если выбор можно менять).
    m.on('click', AIR_ALT_HIT_LAYER, () => branchAction.current?.())
    m.on('mouseenter', AIR_ALT_HIT_LAYER, () => {
      if (branchAction.current) m.getCanvas().style.cursor = 'pointer'
    })
    m.on('mouseleave', AIR_ALT_HIT_LAYER, () => {
      m.getCanvas().style.cursor = ''
    })
    onStyleReady(m)
    setMap(m)
  }
  useEffect(
    () => () => {
      if (getCurrentMap() === mapRef.current?.getMap()) setCurrentMap(null)
    },
    [],
  )

  // Режим 3D/2D и смена стиля: рельеф
  useEffect(() => {
    if (map) applyTerrain(map)
  }, [map, view3d, terrain])

  // Зоны без связи (мониторинг не дрона — без них, DESIGN §3.4)
  const showZones = scene.showZones
  useEffect(() => {
    push(OVERLAY.zones, showZones ? zonesFC(reference) : EMPTY_FC)
  }, [map, reference, showZones])

  // ── Ветки маршрута дрона: выбранная — линия маршрута (синяя), другая — серая, нажатие выбирает ──
  const branches = scene.routeGeometry ? null : route.branches
  const inactiveChoice = branches ? (branches.active === 'detour' ? 'direct' : 'detour') : null
  const inactiveLine = branches ? (inactiveChoice === 'detour' ? branches.detour : branches.direct) : null
  const altCoords = (inactiveLine?.geometry.coordinates as LngLat[] | undefined) ?? null
  const choose = scene.onDroneRouteChange
  const branchAction = useRef<(() => void) | null>(null)
  branchAction.current = branches && inactiveChoice && choose ? () => choose(inactiveChoice, branches.direct) : null
  useEffect(() => {
    push(OVERLAY.airAlt, lineFC(altCoords, { choice: inactiveChoice }))
  }, [map, altCoords, inactiveChoice])
  const branchLabels = useMemo(() => {
    if (!branches) return []
    const seg = branches.direct.comm_segments[0]
    const directAt = pointAtFraction(branches.direct.geometry.coordinates as LngLat[], seg ? seg.from_fraction / 2 : 0.3)
    const detourAt = pointAtFraction(
      branches.detour.geometry.coordinates as LngLat[],
      seg ? (seg.from_fraction + seg.to_fraction) / 2 : 0.6,
    )
    // Подписи — по разные стороны: обход уходит на запад — его подпись левее линии, прямой — правее (и наоборот).
    const directMid = pointAtFraction(branches.direct.geometry.coordinates as LngLat[], seg ? (seg.from_fraction + seg.to_fraction) / 2 : 0.5)
    const west = Boolean(detourAt && directMid && detourAt[0] < directMid[0])
    return [
      {
        choice: 'direct' as const,
        at: directAt,
        anchor: west ? ('left' as const) : ('right' as const),
        title: 'Напрямую',
        route: branches.direct,
        risk: 'риск: нет связи',
      },
      {
        choice: 'detour' as const,
        at: detourAt,
        anchor: west ? ('right' as const) : ('left' as const),
        title: 'В обход зоны',
        route: branches.detour,
        risk: null,
      },
    ]
  }, [branches])
  // Смена ветки — та же пара точек: линия перерисовывается сразу, без облёта и прорисовки.
  const activeBranch = branches?.active ?? null
  useEffect(() => {
    if (map && activeBranch && !animating.current) drawLine(current.current.coords)
    // drawLine читает текущую геометрию из current
  }, [map, activeBranch])

  // ── Маршрут и анимация ──
  const routeVehicle = useRef<MaplibreMarker | null>(null)
  const [routeMarkerAt, setRouteMarkerAt] = useState<LngLat | null>(null)
  const anim = useRef<RouteAnimation | null>(null)
  const flight = useRef(0)
  const animating = useRef(false)
  const pendingRefit = useRef(false)
  const prevKey = useRef<string | null>(null)
  const hadRoute = useRef(false)
  /** Ключ последней вписанной своей линии (симуляция). Сбрасывается, когда показан другой маршрут. */
  const fittedCustom = useRef<string | null>(null)
  /** Чем вписан последний кадр — чтобы понять, не закрыла ли его выросшая легенда. */
  const lastFit = useRef<FitResult | null>(null)

  const override = scene.routeGeometry?.coordinates ?? null
  const coords = override ?? route.coordinates
  const lineKind = override ? (scene.mode === 'car' ? 'road' : 'air') : route.kind
  const animKey = override
    ? customGeometryKey(scene.mode, override)
    : routeAnimationKey({
        originId: scene.endpoints?.originId,
        destinationId: scene.endpoints?.destinationId,
        mode: scene.mode,
        geometry: route.active ? route.readiness : 'none',
      })
  const ends = scene.endpoints?.originId && scene.endpoints.destinationId ? scene.endpoints : null
  const current = useRef({ coords, lineKind, mode: scene.mode, view3d, padding, reduced, ends })
  current.current = { coords, lineKind, mode: scene.mode, view3d, padding, reduced, ends }

  function drawLine(c: LngLat[] | null) {
    const { lineKind: k, mode } = current.current
    push(OVERLAY.air, k === 'air' ? lineFC(c, { mode }) : EMPTY_FC)
    push(OVERLAY.road, k === 'road' ? lineFC(c, { mode }) : EMPTY_FC)
  }

  function stopAnimation() {
    anim.current?.cancel()
    anim.current = null
    animating.current = false
    flight.current++
  }

  function fitCurrent(duration: number) {
    const m = mapRef.current?.getMap()
    if (!m) return
    const { coords: c, view3d: v3, padding: p } = current.current
    const overlays = measureMapOverlays(m.getCanvas())
    let fit: FitResult | null = null
    if (c && c.length >= 2) fit = fitCoordinates(m, c, { padding: p, view3d: v3, duration, alongRoute: true, overlays })
    else if (reference && current.current.ends) {
      const ends = reference.points.filter((pt) => pt.id === current.current.ends!.originId || pt.id === current.current.ends!.destinationId)
      fit = fitCoordinates(m, ends.map((pt) => [pt.lon, pt.lat] as LngLat), { padding: p, view3d: v3, duration, alongRoute: false, maxZoom: 11, overlays })
    } else if (reference) {
      const pts = reference.points.map((pt) => [pt.lon, pt.lat] as LngLat)
      fit = fitCoordinates(m, pts, { padding: p, view3d: v3, duration, alongRoute: false, maxZoom: 11, overlays })
    }
    if (fit) {
      lastFit.current = fit
      clearCameraTouched()
    }
  }

  useEffect(() => {
    const m = mapRef.current?.getMap()
    if (!map || !m) return
    const prev = prevKey.current
    prevKey.current = animKey
    const c = current.current.coords
    const hasLine = Boolean(c && c.length >= 2)

    if (!hasLine) {
      stopAnimation()
      drawLine(null)
      setRouteMarkerAt(null)
      useMapRuntime.setState({ progress: null })
      // Линию сняли (журнал, другая заявка, нет дорожного маршрута) — обзор пунктов без поворота.
      // Пока строится новый маршрут, камеру не трогаем: её подвинет готовая линия.
      if (hadRoute.current && (!animKey || animKey.endsWith('|none'))) fitCurrent(motionDuration(CAMERA_MS))
      hadRoute.current = false
      // Вернётся та же своя линия (журнал → мониторинг) — её снова нужно вписать.
      fittedCustom.current = null
      return
    }
    hadRoute.current = true

    if (override && shouldFitCustom(animKey, fittedCustom.current)) {
      // Новая своя линия (симуляция): прорисовки нет, но кадр вписывается — один раз на линию.
      // Шедшая прорисовка прежнего маршрута останавливается, иначе её кадры закрыли бы новую линию.
      stopAnimation()
      drawLine(c)
      setRouteMarkerAt(null)
      useMapRuntime.setState({ progress: null })
      fittedCustom.current = animKey
      pendingRefit.current = false
      fitCurrent(motionDuration(CAMERA_MS))
      return
    }

    if (override || !shouldAnimate(prev, animKey)) {
      // Тот же ключ (груз, ставка, обратный груз) или та же своя линия (ответ опроса): линия стоит, кадр не трогаем.
      if (!animating.current) {
        drawLine(c)
        setRouteMarkerAt(null)
        useMapRuntime.setState({ progress: override ? null : 1 })
      }
      return
    }

    // Новый маршрут: облёт камеры (1,2 с), затем прорисовка (2 с). Во время прорисовки камера стоит.
    stopAnimation()
    fittedCustom.current = null
    const token = flight.current
    const line = c!
    drawLine(null)
    setRouteMarkerAt(line[0]!)
    useMapRuntime.setState({ progress: 0 })
    animating.current = true
    const cameraMs = motionDuration(CAMERA_MS)
    let started = false
    const start = () => {
      if (started || token !== flight.current) return
      started = true
      anim.current = playRouteAnimation(
        motionDuration(ROUTE_ANIMATION_MS),
        (f) => {
          if (token !== flight.current) return
          drawLine(sliceLineByFraction(line, f))
          const at = pointAtFraction(line, f)
          if (at) routeVehicle.current?.setLngLat(at)
          useMapRuntime.setState({ progress: f })
        },
        () => {
          if (token !== flight.current) return
          animating.current = false
          anim.current = null
          // Во время прорисовки могли выбрать другую ветку маршрута дрона — показать текущую линию.
          drawLine(current.current.coords)
          // Транспорт виден только во время прорисовки: в конце он закрыл бы маркер пункта назначения.
          setRouteMarkerAt(null)
          if (pendingRefit.current) {
            pendingRefit.current = false
            fitCurrent(motionDuration(CAMERA_MS))
          }
        },
      )
    }
    m.once('moveend', start)
    fitCurrent(cameraMs)
    // Камера могла не сдвинуться (уже на месте) — тогда moveend не придёт.
    const fallback = window.setTimeout(start, cameraMs + 120)
    return () => window.clearTimeout(fallback)
    // Запуск — только по смене ключа; геометрия читается из current.
  }, [map, animKey])

  // Размонтирование: остановить прорисовку.
  useEffect(() => () => stopAnimation(), [])

  // ── Отступы под закреплённые панели (§13.5) ──
  useEffect(() => {
    if (!map) return
    return subscribeCameraPadding((next) => {
      // Слушатель вызывается внутри изменения стора панелей, до перерисовки: отступы из рендера ещё старые.
      current.current = { ...current.current, padding: next }
      if (animating.current) {
        pendingRefit.current = true
        return
      }
      fitCurrent(motionDuration(CAMERA_MS))
    })
  }, [map, reference])

  // ── Легенда и HUD выросли (строка маршрута, строки мониторинга при потере связи) ──
  useEffect(() => {
    if (!map) return
    return subscribeMapOverlays(() => {
      const fit = lastFit.current
      if (!fit || fit.cramped || isCameraTouched()) return
      if (paddingClearsOverlays(fit.padding, current.current.padding, measureMapOverlays(map.getCanvas()))) return
      if (animating.current) {
        pendingRefit.current = true
        return
      }
      fitCurrent(motionDuration(CAMERA_MS))
    })
  }, [map, reference])

  // Первый показ: вписать маршрут или все точки
  const firstFit = useRef(false)
  useEffect(() => {
    if (!map || !reference || firstFit.current) return
    firstFit.current = true
    if (!current.current.coords) fitCurrent(0)
  }, [map, reference])

  // 2D/3D: наклон и поворот
  const firstView = useRef(true)
  useEffect(() => {
    if (!map) return
    if (firstView.current) {
      firstView.current = false
      return
    }
    if (animating.current) pendingRefit.current = true
    else fitCurrent(motionDuration(CAMERA_MS))
  }, [map, view3d])

  // ── Маркеры ──
  const highlight = new Set(scene.highlight)
  const origin = scene.endpoints?.originId ?? null
  const destination = scene.endpoints?.destinationId ?? null
  const points: Point[] = reference?.points ?? []

  // Подписи маркеров мониторинга не уходят за край свободной области и под легенду (переносятся на другую сторону).
  const vehicleLabel = useRef<HTMLSpanElement>(null)
  const plannedLabel = useRef<HTMLSpanElement>(null)
  const vehicleSide = useLabelSide(map, vehicleLabel, 'left', padding, [
    scene.vehicle?.position[0],
    scene.vehicle?.position[1],
    scene.vehicle?.label,
  ])
  const plannedSide = useLabelSide(map, plannedLabel, 'right', padding, [scene.planned?.position[0], scene.planned?.position[1], scene.planned?.label])

  return (
    <MapGL
      ref={mapRef}
      mapLib={maplibregl}
      initialViewState={INITIAL_VIEW}
      mapStyle={style}
      styleDiffing={false}
      attributionControl={false}
      maplibreLogo={false}
      minZoom={MIN_ZOOM}
      maxZoom={MAX_ZOOM}
      maxPitch={MAX_PITCH}
      maxBounds={MAX_BOUNDS}
      reduceMotion={reduced}
      locale={{ 'Map.Title': 'Карта месторождения', 'Marker.Title': 'Маркер' }}
      onLoad={(e) => onLoad(e.target)}
      onError={(e) => onError(e as MaplibreErrorEvent & { sourceId?: string })}
      onSourceData={(e) => onSourceData(e)}
      style={{ position: 'absolute', inset: 0 }}
    >
      {showZones && reference?.comm_zones.map((z) => (
        <Marker key={z.id} longitude={z.center_lon} latitude={z.center_lat} anchor="center">
          <ZoneLabel />
        </Marker>
      ))}
      {branches &&
        branchLabels.map((b) =>
          b.at ? (
            <Marker key={b.choice} longitude={b.at[0]} latitude={b.at[1]} anchor={b.anchor} offset={[b.anchor === 'left' ? 10 : -10, 0]} style={{ zIndex: 1 }}>
              <BranchLabel
                title={b.title}
                distance={formatDistance(b.route.distance_m)}
                risk={b.risk}
                active={branches.active === b.choice}
                onChoose={choose ? () => choose(b.choice, branches.direct) : null}
              />
            </Marker>
          ) : null,
        )}
      {points.map((p) => (
        <Marker key={p.id} longitude={p.lon} latitude={p.lat} anchor="center" style={{ zIndex: p.id === destination ? 3 : 2 }}>
          <PointMarker
            point={p}
            endpoint={p.id === origin ? 'origin' : p.id === destination ? 'destination' : null}
            highlighted={highlight.has(p.id)}
            count={scene.counts?.[p.id] ?? null}
            active={scene.activePointId === p.id}
            clickMode={scene.clickMode}
            onClick={scene.onPointClick}
          />
        </Marker>
      ))}
      {scene.vehicle ? (
        <Marker longitude={scene.vehicle.position[0]} latitude={scene.vehicle.position[1]} anchor="center" style={{ zIndex: 5 }}>
          <VehicleMarker spec={scene.vehicle} labelSide={vehicleSide} labelRef={vehicleLabel} />
        </Marker>
      ) : null}
      {scene.planned ? (
        <Marker longitude={scene.planned.position[0]} latitude={scene.planned.position[1]} anchor="center" style={{ zIndex: 4 }}>
          <PlannedMarker spec={scene.planned} labelSide={plannedSide} labelRef={plannedLabel} />
        </Marker>
      ) : null}
      {map && routeMarkerAt && !scene.vehicle && !override ? (
        <ImperativeMarker map={map} at={routeMarkerAt} markerRef={routeVehicle}>
          <RouteVehicleMarker mode={scene.mode} />
        </ImperativeMarker>
      ) : null}
    </MapGL>
  )
}

/**
 * Маркер, положение которого меняется на каждом кадре без перерисовки React (прорисовка маршрута).
 * `at` — начальное положение; дальше — `markerRef.current.setLngLat()`.
 */
function ImperativeMarker({
  map,
  at,
  markerRef,
  children,
}: {
  map: MaplibreMap
  at: LngLat
  markerRef: React.RefObject<MaplibreMarker | null>
  children: React.ReactNode
}) {
  const element = useMemo(() => document.createElement('div'), [])
  useEffect(() => {
    const mk = new maplibregl.Marker({ element, anchor: 'center' }).setLngLat(at).addTo(map)
    mk.getElement().style.zIndex = '5'
    markerRef.current = mk
    return () => {
      mk.remove()
      if (markerRef.current === mk) markerRef.current = null
    }
    // Положение при создании; дальше двигает анимация или следующий эффект.
  }, [map, element])
  useEffect(() => {
    markerRef.current?.setLngLat(at)
  }, [at[0], at[1]])
  return createPortal(children, element)
}
