/**
 * Карта мониторинга: маркер транспорта с плавной доводкой, устаревший маркер и расчётное положение
 * при потере связи, HUD, строки легенды и плашка «Связь потеряна» под блоком А/Б (DESIGN §3.4, §4.2).
 * Линию симуляции карта вписывает в кадр сама (один раз на линию); зоны без связи — только у дрона.
 *
 * Отдельный компонент: доводка перерисовывает его до ~30 раз в секунду, панели при этом не трогаются.
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Slot } from '@/app/shell'
import { bearingOf, headingAt, type LngLat } from '@/features/map/geometry'
import { getCurrentMap, markCameraTouched, topOverlayRef } from '@/features/map/runtime'
import { MapScene, type Endpoints } from '@/features/map/scene'
import { HudBar, HudFrame } from '@/features/map/ui/MapHud'
import { Banner, MODE_NAME, ModeIcon, SimulationTag } from '@/shared/ui'
import type { SimulationView } from './api'
import { FLIGHT_STATUS_TEXT, hudStatusText, lostBannerParts, modelTimeText, staleLabel, type MonitorDisplay } from './display'
import type { MotionSample } from './interpolation'
import { useGlide } from './useGlide'

function LegendRow({ swatch, children }: { swatch: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className="grid w-4 shrink-0 place-items-center">
        {swatch}
      </span>
      {children}
    </li>
  )
}

export function MonitoringMap({
  sim,
  display,
  ageS,
  follow,
  reduced,
}: {
  sim: SimulationView
  display: MonitorDisplay
  ageS: number
  follow: boolean
  reduced: boolean
}) {
  const line = sim.route_geometry.coordinates as LngLat[]
  // Повторный запуск (номер прохода растёт) и смена связи — маркер переставляется, а не едет.
  const runs = sim.events.filter((e) => e.type === 'simulation_restarted').length
  const snapKey = `${sim.id}|${display.vehicleState}|${runs}`

  const vehicleTarget = useMemo<MotionSample>(
    () => ({ position: display.position, fraction: display.vehicleState === 'live' ? sim.telemetry.route_fraction : null }),
    [display.position, display.vehicleState, sim.telemetry.route_fraction],
  )
  const plannedTarget = useMemo<MotionSample | null>(
    () => (display.planned ? { position: display.planned.position, fraction: display.planned.routeFraction } : null),
    [display.planned],
  )
  const vehicleAt = useGlide(vehicleTarget, line, { snapKey, reduced })
  const plannedAt = useGlide(plannedTarget, line, { snapKey: `${sim.id}|${runs}`, reduced })
  const heading = useTravelHeading(line, vehicleAt)

  // «Камера следует за транспортом»: центр карты — на показанном положении маркера.
  useEffect(() => {
    if (!follow || !vehicleAt) return
    // Камерой управляет пользователь: карта не перевписывает маршрут сама (например, при росте легенды).
    markCameraTouched()
    getCurrentMap()?.jumpTo({ center: vehicleAt })
  }, [follow, vehicleAt])

  const endpoints: Endpoints = { originId: sim.air_route.origin_id, destinationId: sim.air_route.destination_id }
  const stale = display.vehicleState === 'stale'
  const banner = display.lost ? lostBannerParts(sim, ageS) : null

  return (
    <>
      <MapScene
        endpoints={endpoints}
        mode={sim.mode}
        clickMode="none"
        endpointsControl="readonly"
        highlight={[endpoints.originId!, endpoints.destinationId!]}
        routeGeometry={sim.route_geometry as { type: 'LineString'; coordinates: LngLat[] }}
        showZones={sim.mode === 'drone'}
        vehicle={
          vehicleAt
            ? { mode: sim.mode, position: vehicleAt, state: display.vehicleState, label: stale ? staleLabel(ageS) : undefined, heading }
            : null
        }
        planned={plannedAt ? { position: plannedAt } : null}
        hud={<MonitoringHud sim={sim} display={display} />}
        legend={
          <>
            <LegendRow swatch={<ModeIcon mode={sim.mode} size={14} className="text-blue" />}>
              {MODE_NAME[sim.mode]} · симуляция
            </LegendRow>
            {stale ? (
              <LegendRow swatch={<i className="block size-2.5 rounded-full bg-(--map-stale-fill) shadow-[0_0_0_2px_var(--map-stale-ring)]" />}>
                Последняя полученная позиция
              </LegendRow>
            ) : null}
            {plannedAt ? (
              <LegendRow swatch={<i className="block size-2.5 rounded-full border border-dashed border-blue-bright bg-blue-soft" />}>
                Расчётное положение по плану
              </LegendRow>
            ) : null}
          </>
        }
      />
      {banner ? (
        <Slot name="mapTop">
          {/* Обёртку измеряет карта: маршрут вписывается ниже плашки, подписи маркеров под неё не уходят. */}
          <div ref={topOverlayRef} className="max-w-full">
            <Banner tone="fail" floating role="alert" title={banner.title} className="max-w-[500px]">
              {banner.detail}
              <span aria-hidden> · {banner.age}</span>
            </Banner>
          </div>
        </Slot>
      ) : null}
    </>
  )
}

/** HUD (DESIGN §4.2): транспорт и статус, время модели с ускорением, полоса хода рейса, метка симуляции. */
function MonitoringHud({ sim, display }: { sim: SimulationView; display: MonitorDisplay }) {
  const muted = display.lost || sim.status === 'stopped'
  return (
    <HudFrame label="Состояние рейса (симуляция)">
      <div className="flex items-center gap-2 text-[14px] leading-5 font-semibold text-ink">
        <ModeIcon mode={sim.mode} size={18} className={muted ? 'shrink-0 text-ink-4' : 'shrink-0 text-blue'} />
        <span className="min-w-0">
          {MODE_NAME[sim.mode]} · {hudStatusText(sim, display)}
        </span>
      </div>
      <div className="text-[13px] leading-[18px] text-ink-2">
        {display.lost ? `Последний статус: ${FLIGHT_STATUS_TEXT[display.flightStatus].toLowerCase()}` : modelTimeText(display.modelTimeS, sim.clock.speedup)}
      </div>
      <HudBar value={display.progress} muted={muted} />
      <div className="flex items-center gap-1.5">
        <SimulationTag>симуляция · ×{sim.clock.speedup}</SimulationTag>
        {sim.status === 'paused' ? <SimulationTag>пауза</SimulationTag> : null}
      </div>
    </HudFrame>
  )
}

/** Разница двух азимутов, градусы 0…180. */
function angleBetween(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

/**
 * Курс модели транспорта (только изображение, не телеметрия): азимут звена маршрута под транспортом,
 * развёрнутый по направлению движения — на обратном рейсе модель летит носом к базе. Стоит — курс прежний.
 */
function useTravelHeading(line: LngLat[], at: LngLat | null): number | null {
  const state = useRef<{ at: LngLat | null; heading: number | null }>({ at: null, heading: null })
  return useMemo(() => {
    const prev = state.current
    if (!at) return prev.heading
    const along = headingAt(line, at)
    let heading = prev.heading ?? along
    const moved = prev.at && (prev.at[0] !== at[0] || prev.at[1] !== at[1])
    if (moved && along !== null) {
      const travel = bearingOf([prev.at!, at])
      heading = angleBetween(travel, along) <= 90 ? along : (along + 180) % 360
    }
    state.current = { at, heading }
    return heading
  }, [line, at])
}
