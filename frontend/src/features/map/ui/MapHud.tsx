/**
 * HUD (DESIGN §4.2), 224 px: значок и название транспорта, статус, линия и её длина из API,
 * полоса прорисовки. В мониторинге содержимое HUD задаёт панель рейса через `<MapScene hud={…} />`.
 */
import { formatDistance, NO_DATA } from '@/shared/lib/format'
import { GlassPanel, MODE_NAME, ModeIcon, ProvenanceTag, type Mode } from '@/shared/ui'
import { hudOverlayRef, useMapRuntime } from '../runtime'
import type { SceneRoute } from '../route'

export function HudFrame({ children, label = 'Состояние маршрута' }: { children: React.ReactNode; label?: string }) {
  return (
    // Обёртка измеряется картой: маршрут вписывается выше HUD (camera.ts).
    <div ref={hudOverlayRef}>
      <GlassPanel as="section" aria-label={label} density="regular" radius="capsule" className="grid w-56 grid-cols-[minmax(0,1fr)] gap-[7px] px-3 py-2.5">
        {children}
      </GlassPanel>
    </div>
  )
}

/** Полоса прогресса HUD (0…1). `null` — полосы нет. */
export function HudBar({ value, muted = false }: { value: number | null; muted?: boolean }) {
  if (value === null) return null
  return (
    <div className="h-1 overflow-hidden rounded-[2px] bg-track-strong" aria-hidden>
      <i className={muted ? 'block h-full bg-ink-4' : 'block h-full bg-blue'} style={{ width: `${Math.round(value * 100)}%` }} />
    </div>
  )
}

export function RouteHud({ mode, route }: { mode: Mode; route: SceneRoute }) {
  const progress = useMapRuntime((s) => s.progress)
  let status: string
  if (route.readiness === 'pending') status = route.kind === 'road' ? 'строим маршрут…' : 'загружаем линию…'
  else if (route.readiness === 'none') status = route.kind === 'road' ? 'нет маршрута по дорогам' : 'нет линии'
  else status = progress !== null && progress < 1 ? 'прорисовка маршрута' : 'маршрут показан'

  const line = route.kind === 'road' ? 'По дорогам' : 'По воздуху'
  return (
    <HudFrame>
      <div className="flex items-center gap-2 text-[14px] leading-5 font-semibold text-ink">
        <ModeIcon mode={mode} size={18} className="shrink-0 text-blue" />
        <span className="min-w-0">
          {MODE_NAME[mode]} · {status}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 text-[13px] leading-[18px] text-ink-2">
        <span className="truncate">
          {line} · {route.distanceM !== null ? formatDistance(route.distanceM) : route.readiness === 'pending' ? '…' : NO_DATA}
        </span>
        {route.readiness !== 'ready' ? null : route.kind === 'road' ? (
          <ProvenanceTag kind="verified" source="OSM" asOf={route.road?.fetched_at ?? null} note="Дорожный маршрут OSRM по данным OpenStreetMap" />
        ) : (
          <ProvenanceTag kind="synthetic" note="Модельная линия между точками: не траектория и не разрешение на полёт" />
        )}
      </div>
      <HudBar value={route.readiness === 'ready' ? progress : null} />
      <span className="sr-only" aria-live="polite">
        {route.readiness === 'ready' && progress === 1 ? `${MODE_NAME[mode]}: маршрут показан, ${formatDistance(route.distanceM)}` : ''}
      </span>
    </HudFrame>
  )
}
