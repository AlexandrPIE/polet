/**
 * Корневой layout-маршрут (ARCHITECTURE §13.1): карта во весь экран и плавающие над ней
 * верхняя строка, навигация, боковые панели с ручками, свободная область карты, нижний лист.
 * Карта (`MapStage`) при переходах между маршрутами не размонтируется.
 * Дочерние маршруты отдают содержимое через `<Slot name="…">` (app/shell/slots.tsx).
 */
import { useEffect } from 'react'
import { Outlet } from 'react-router'
import { MapStage } from '@/features/map/MapStage'
import { selectGeometry, usePanels } from '@/features/workspace/panels'
import { useShallow } from 'zustand/react/shallow'
import { CenterStage } from './shell/CenterStage'
import { Dock } from './shell/Dock'
import { LiveRegions } from './shell/LiveRegions'
import { MapOverlay } from './shell/MapOverlay'
import { SidePanel } from './shell/SidePanel'
import { ShellSlotsProvider } from './shell/slots'
import { TopBar } from './shell/TopBar'

function useViewportSync() {
  const setViewport = usePanels((s) => s.setViewport)
  useEffect(() => {
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [setViewport])
}

function Shell() {
  useViewportSync()
  const { left, right, present, viewport } = usePanels(
    useShallow((s) => ({ left: s.left, right: s.right, present: s.present, viewport: s.viewport })),
  )
  const geometry = selectGeometry({ left, right, present, viewport })
  const compact = geometry.mode === 'compact'

  return (
    <div className="relative h-full w-full overflow-hidden bg-map-land" data-layout={geometry.mode}>
      {/* Слой карты: во весь экран, под всеми панелями. */}
      <div className="absolute inset-0 z-0" data-shell-map>
        <MapStage />
      </div>

      <MapOverlay free={geometry.free} sheetPresent={present.bottom} />
      <CenterStage present={present.center} geometry={geometry} />

      <SidePanel side="left" mode={left} present={present.left} geometry={geometry.left} compact={compact} />
      <SidePanel side="right" mode={right} present={present.right} geometry={geometry.right} compact={compact} />

      <TopBar compact={compact} />
      <Dock compact={compact} />

      <LiveRegions />
      {/* Маршрут рендерит только слоты — своей разметки в потоке у него нет. */}
      <Outlet />
    </div>
  )
}

export function AppShell() {
  return (
    <ShellSlotsProvider>
      <Shell />
    </ShellSlotsProvider>
  )
}
