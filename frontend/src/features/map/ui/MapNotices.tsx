/**
 * Сообщения под блоком А/Б (DESIGN §4.2, §7): метка «Симуляция · точки условные» (всегда),
 * одинаковые пункты, загрузка и отсутствие дорожного маршрута с «Повторить», короткие подсказки.
 * И плашка сверху: подложка недоступна.
 */
import { RotateCcw } from 'lucide-react'
import { Banner, Button } from '@/shared/ui'
import { useMapRuntime } from '../runtime'
import type { SceneRoute } from '../route'

/** Метка «Симуляция · точки условные» — всегда на карте, янтарная (DESIGN §4.2). */
export function SimulationLabel() {
  return (
    <span className="rounded-pill border border-sim-tag-line bg-sim-tag-bg px-2.5 py-1 text-[11px] leading-[15px] font-semibold whitespace-nowrap text-sim-tag-ink backdrop-blur-[10px]">
      Симуляция · точки условные
    </span>
  )
}

export function RouteNotices({ route, showRoute }: { route: SceneRoute; showRoute: boolean }) {
  const notice = useMapRuntime((s) => s.notice)
  return (
    <>
      {route.samePoints ? (
        <Banner tone="risk" floating role="status" className="max-w-[460px]">
          Выберите разные пункты отправления и назначения
        </Banner>
      ) : null}
      {showRoute && route.kind === 'road' && route.readiness === 'pending' && route.active ? (
        <Banner tone="info" floating role="status" className="max-w-[460px]">
          Строим маршрут по дорогам…
        </Banner>
      ) : null}
      {showRoute && route.kind === 'road' && route.readiness === 'none' && route.failure ? (
        <Banner
          tone="risk"
          floating
          role="status"
          title="Маршрут по дорогам не найден."
          className="max-w-[460px]"
          action={
            route.retry ? (
              <Button variant="secondary" icon={<RotateCcw aria-hidden className="size-3.5" />} onClick={route.retry}>
                Повторить
              </Button>
            ) : null
          }
        >
          {route.failure}
        </Banner>
      ) : null}
      {showRoute && route.kind === 'air' && route.failure ? (
        <Banner tone="risk" floating role="status" className="max-w-[460px]">
          {route.failure}
        </Banner>
      ) : null}
      {notice ? (
        <Banner key={notice.id} tone={notice.tone} floating role="status" className="max-w-[460px]">
          {notice.text}
        </Banner>
      ) : null}
    </>
  )
}

/** Отказ подложки (§13.3): плашка над картой; точки, маршруты и зоны остаются на однотонном фоне. */
export function BasemapBanner() {
  const basemap = useMapRuntime((s) => s.basemap)
  if (basemap !== 'failed') return null
  return (
    <Banner
      tone="risk"
      floating
      role="status"
      className="max-w-[500px]"
      action={
        <Button variant="secondary" icon={<RotateCcw aria-hidden className="size-3.5" />} onClick={() => useMapRuntime.setState({ basemap: 'loading' })}>
          Повторить
        </Button>
      }
    >
      Подложка карты недоступна. Расчёты и координаты работают
    </Banner>
  )
}
