/**
 * Слой карты оболочки (AppShell рендерит его во весь экран под панелями и не размонтирует при переходах).
 *
 * Состав: 3D-карта MapLibre (MapCanvas) или, без WebGL, таблица точек; элементы свободной области
 * через слоты оболочки — блок А/Б (`mapTop`), плашка отказа подложки (`banner`), управление (`mapControls`),
 * легенда (`mapLegend`), HUD (`mapHud`), атрибуция (`mapAttribution`, в футере). Пометка «данные модельные,
 * точки условные» — постоянно в футере оболочки.
 *
 * Что показывает карта — сцена (scene.tsx): по умолчанию из адреса и стора рабочего пространства,
 * панели уточняют её компонентом `<MapScene … />`.
 */
import './map.css'
import { useEffect, useMemo, useState } from 'react'
import { useReference, type Point } from '@/api/queries'
import { Slot } from '@/app/shell'
import { useCameraPadding } from '@/features/workspace/panels'
import { Banner, GlassPanel, PanelBody, PanelHeader, Skeleton } from '@/shared/ui'
import { OVERLAY_ROOM } from './camera'
import { hasWebGL, readMapTilerKey, selectMapSources } from './config'
import { MapCanvas } from './MapCanvas'
import { useSceneRoute } from './route'
import { useMapRuntime } from './runtime'
import { useMapScene, type ResolvedScene } from './scene'
import { EndpointsBar } from './ui/EndpointsBar'
import { MapAttribution } from './ui/MapAttribution'
import { MapControls } from './ui/MapControls'
import { RouteHud } from './ui/MapHud'
import { MapLegend } from './ui/MapLegend'
import { BasemapBanner, RouteNotices } from './ui/MapNotices'
import { PointsTable } from './ui/PointsTable'

export { MapStub } from './MapStub'

export function MapStage() {
  const reference = useReference()
  const scene = useMapScene()
  const route = useSceneRoute(scene.routeGeometry ? null : scene.endpoints, scene.mode, scene.droneRoute)
  const sources = useMemo(() => selectMapSources(readMapTilerKey()), [])
  // Подложка по умолчанию — спутник, если он доступен (есть ключ MapTiler). Без ключа — схема «Сумерки»;
  // если снимки не загрузятся, MapCanvas сам вернёт схему.
  useEffect(() => {
    if (sources.satellite) useMapRuntime.setState({ satellite: true })
  }, [sources])
  const [supported] = useState(() => hasWebGL())
  const webglOk = useMapRuntime((s) => s.webgl)
  const canDraw = supported && webglOk
  const points = reference.data?.points ?? []

  const showRoute = scene.endpoints !== null && !scene.routeGeometry
  const hud =
    scene.hud !== undefined ? scene.hud : showRoute && route.active ? <RouteHud mode={scene.mode} route={route} /> : null

  return (
    <>
      {canDraw ? (
        <MapCanvas
          reference={reference.data}
          scene={scene}
          route={route}
          onFatal={() => useMapRuntime.setState({ webgl: false })}
        />
      ) : (
        <NoWebGlFallback points={points} scene={scene} loading={reference.isPending} />
      )}

      <Slot name="banner">
        {canDraw ? <BasemapBanner /> : null}
        {reference.isError ? (
          <Banner tone="fail" floating role="alert" className="max-w-[500px]">
            Нет связи с сервером расчётов: точки карты не загружены
          </Banner>
        ) : null}
      </Slot>

      <Slot name="mapTop">
        <EndpointsBar scene={scene} points={points} />
        <RouteNotices route={route} showRoute={showRoute} />
      </Slot>

      {canDraw ? (
        <Slot name="mapControls">
          <MapControls satelliteAvailable={sources.satellite !== null} />
        </Slot>
      ) : null}

      {canDraw ? (
        <Slot name="mapLegend">
          <MapLegend
            mode={scene.mode}
            showRoute={showRoute && route.readiness === 'ready'}
            showZones={scene.showZones && (reference.data?.comm_zones.length ?? 0) > 0}
            extra={scene.legend}
          />
        </Slot>
      ) : null}

      {hud ? <Slot name="mapHud">{hud}</Slot> : null}

      <Slot name="mapAttribution">
        <MapAttribution sources={sources} />
      </Slot>
    </>
  )
}

/** Нет WebGL (§13.3): вместо карты — таблица точек с координатами и расстояниями; остальное работает. */
function NoWebGlFallback({ points, scene, loading }: { points: Point[]; scene: ResolvedScene; loading: boolean }) {
  const padding = useCameraPadding()
  return (
    <div className="absolute inset-0 bg-map-land">
      <div
        className="absolute flex justify-center"
        style={{
          left: padding.left,
          right: padding.right + OVERLAY_ROOM.right,
          top: padding.top + OVERLAY_ROOM.top,
          bottom: padding.bottom + 40,
        }}
      >
        <GlassPanel as="section" aria-label="Точки без карты" density="strong" className="flex max-h-full w-[560px] max-w-full flex-col">
          <PanelBody>
            <PanelHeader eyebrow="Карта недоступна" title="Точки месторождения" />
            <Banner tone="info">Браузер не смог включить WebGL, поэтому вместо карты — таблица точек. Расчёты и сохранение работают.</Banner>
            {loading ? (
              <Skeleton className="h-40 w-full" />
            ) : (
              <PointsTable
                points={points}
                fromId={scene.endpoints?.originId}
                clickMode={scene.clickMode}
                onPointClick={scene.onPointClick}
                destinationId={scene.endpoints?.destinationId}
                activePointId={scene.activePointId}
                counts={scene.counts}
              />
            )}
          </PanelBody>
        </GlassPanel>
      </div>
    </div>
  )
}
