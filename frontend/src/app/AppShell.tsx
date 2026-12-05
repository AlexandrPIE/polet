/**
 * Корневой layout-маршрут (ARCHITECTURE §13.1): карта во весь экран и плавающие над ней
 * шапка, сайдбар (навигация и левая панель), правая панель, свободная область карты, нижний лист и футер.
 * Шапка, сайдбар, правая панель и футер прижаты к краям экрана (DESIGN §2, версия 3).
 * Карта (`MapStage`) при переходах между маршрутами не размонтируется.
 * Дочерние маршруты отдают содержимое через `<Slot name="…">` (app/shell/slots.tsx).
 */
import { useEffect, useRef } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useClock, useReference } from '@/api/queries'
import { MapStage } from '@/features/map/MapStage'
import { workspaceActions } from '@/features/workspace/store'
import { panelsActions, selectGeometry, usePanels } from '@/features/workspace/panels'
import { useShallow } from 'zustand/react/shallow'
import { CenterStage } from './shell/CenterStage'
import { Dock } from './shell/Dock'
import { Footer } from './shell/Footer'
import { LiveRegions } from './shell/LiveRegions'
import { MapOverlay } from './shell/MapOverlay'
import { SidePanel } from './shell/SidePanel'
import { ShellSlotsProvider } from './shell/slots'
import { TopBar } from './shell/TopBar'
import { viewFromPath } from './url'

function useViewportSync() {
  const setViewport = usePanels((s) => s.setViewport)
  useEffect(() => {
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight })
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [setViewport])
}

/**
 * Переход в другой режим открывает панели по умолчанию. Внутри режима (`/calc` → `/orders/:id` после
 * «Рассчитать») состояние панелей не трогается — иначе свёрнутая после расчёта форма тут же раскрылась бы.
 */
function usePanelsResetOnModeChange() {
  const kind = viewFromPath(useLocation().pathname).kind
  const previous = useRef(kind)
  useEffect(() => {
    if (previous.current === kind) return
    previous.current = kind
    panelsActions.modeChanged()
  }, [kind])
}

/** Значения по умолчанию из справочника — в черновик расчёта (заполняет только пустые поля). */
function useWorkspaceDefaults() {
  const defaults = useReference().data?.defaults
  useEffect(() => {
    if (defaults) workspaceActions.applyDefaults(defaults)
  }, [defaults])
}

/** Часы сценария (ARCHITECTURE §15.2): `undefined` — загружаются, `null` — нет данных. */
function useScenarioClock(): string | null | undefined {
  const clock = useClock()
  if (clock.isPending) return undefined
  if (clock.isError) return null
  return clock.data.now_at ?? null
}

function Shell() {
  useViewportSync()
  usePanelsResetOnModeChange()
  useWorkspaceDefaults()
  const clockAt = useScenarioClock()
  const { left, right, present, viewport } = usePanels(
    useShallow((s) => ({ left: s.left, right: s.right, present: s.present, viewport: s.viewport })),
  )
  const geometry = selectGeometry({ left, right, present, viewport })
  const compact = geometry.mode === 'compact'

  return (
    <div className="relative h-full w-full overflow-hidden bg-map-land" data-layout={geometry.mode}>
      {/*
        Порядок в DOM = порядок фокуса (DESIGN §8): верхняя строка → навигация → левая панель → блок А/Б
        и управление картой → правая панель → нижний лист; маркеры карты — последними.
        Наложение задаёт z-index, а не порядок.
      */}
      <TopBar compact={compact} />
      <Dock compact={compact} />

      {/* Основная область для навигации диктором; `contents` — без своей коробки, раскладка не меняется. */}
      <main className="contents">
        <SidePanel side="left" mode={left} present={present.left} geometry={geometry.left} compact={compact} />
        <MapOverlay free={geometry.free} sheetPresent={present.bottom} />
        <SidePanel side="right" mode={right} present={present.right} geometry={geometry.right} compact={compact} />
        <MapOverlay part="sheet" free={geometry.free} sheetPresent={present.bottom} />
        <CenterStage present={present.center} geometry={geometry} />
      </main>
      <Footer compact={compact} clockAt={clockAt} />

      {/* Слой карты: во весь экран, под всеми панелями (z-0). */}
      <div className="absolute inset-0 z-0" data-shell-map>
        <MapStage />
      </div>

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
