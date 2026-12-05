/**
 * Легенда карты (DESIGN §4.2): точки, линия текущего транспорта, зоны без связи, подпись о рельефе.
 * Подпись «рельеф ×3» есть всегда в 3D; без высот — «рельеф недоступен»; в 2D — «вид сверху, рельеф плоский».
 */
import type { ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { GlassPanel, type Mode } from '@/shared/ui'
import { TERRAIN_EXAGGERATION } from '../config'
import { legendOverlayRef, useMapRuntime } from '../runtime'

function Row({ swatch, children }: { swatch: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className="grid w-4 shrink-0 place-items-center">
        {swatch}
      </span>
      {children}
    </li>
  )
}

const dot = 'block size-2.5 rounded-full'

export function MapLegend({
  mode,
  showRoute,
  showZones,
  extra,
}: {
  mode: Mode
  showRoute: boolean
  showZones: boolean
  extra?: ReactNode
}) {
  const { terrain, view3d } = useMapRuntime(useShallow((s) => ({ terrain: s.terrain, view3d: s.view3d })))
  const relief =
    terrain === 'failed'
      ? 'рельеф недоступен'
      : view3d
        ? `рельеф ×${TERRAIN_EXAGGERATION}`
        : 'вид сверху · рельеф плоский'
  return (
    // Обёртка измеряется картой: маршрут вписывается мимо легенды (camera.ts).
    <div ref={legendOverlayRef}>
      <GlassPanel as="section" aria-label="Легенда карты" density="regular" radius="card" className="px-3 py-2.5">
        <ul className="grid gap-[5px] text-[12px] leading-4 font-[550] text-ink-2">
          <Row swatch={<i className={`${dot} bg-blue`} />}>База</Row>
          <Row swatch={<i className={`${dot} bg-white shadow-[0_0_0_2px_var(--blue)]`} />}>Назначение</Row>
          <Row swatch={<i className={`${dot} bg-(--map-pad-fill) shadow-[0_0_0_2px_var(--map-pad-ring)]`} />}>Площадка</Row>
          {showRoute ? (
            mode === 'car' ? (
              <Row swatch={<i className="block h-[4px] w-4 rounded-full bg-mode-car shadow-[0_0_0_1.5px_var(--gray-900)]" />}>
                Дорога · OSM
              </Row>
            ) : (
              <Row
                swatch={
                  <i
                    className="block h-[3px] w-4 rounded-full"
                    style={{
                      backgroundImage: `repeating-linear-gradient(90deg, var(${mode === 'helicopter' ? '--mode-heli' : '--mode-drone'}) 0 5px, transparent 5px 8px)`,
                    }}
                  />
                }
              >
                Воздушная линия · модель
              </Row>
            )
          ) : null}
          {showZones ? (
            <Row swatch={<i className="block size-2.5 rounded-[3px] border border-dashed border-(--map-zone-line) bg-(--map-zone-hatch)" />}>
              Зона без связи · модель
            </Row>
          ) : null}
          {extra}
          <li className="pt-0.5 font-medium text-ink-3">{relief}</li>
        </ul>
      </GlassPanel>
    </div>
  )
}
