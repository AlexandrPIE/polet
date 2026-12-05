/**
 * Что показывает карта — «сцена». Интерфейс между панелями и картой.
 *
 * По умолчанию сцена выводится из адреса и стора рабочего пространства (ARCHITECTURE §13.1):
 *  - «Заявки» (`/`, `/requests/:id`): А и Б — концы выбранной заявки (оба подсвечены), транспорт — `selectedMode`,
 *    клик по маркеру — фильтр очереди по точке (`?point=`), у маркеров — счётчики открытых заявок
 *    из того же запроса очереди, что и список (`GET /requests` с фильтрами из адреса);
 *  - «Расчёт» (`/calc`, `/orders/:id`): А и Б — из черновика (`draft.origin_id`, `draft.destination_id`),
 *    транспорт — `selectedMode`, клик по маркеру назначает пункт назначения;
 *  - план рейса (`/requests/:id/plan`): А и Б — концы прямой заявки, транспорт — `planMode`;
 *  - подтверждённый план и его мониторинг (`/plans/:id…`): А и Б и транспорт — из `GET /plans/{id}`;
 *  - сценарии и мониторинг расчёта (`/orders/:id/…`): А и Б — из черновика;
 *  - журнал, «О проекте»: все точки, без маршрута.
 *
 * Панели, которым нужно больше, кладут поверх умолчаний `<MapScene … />` (как `<Slot>`): заданные свойства
 * заменяют умолчания, пока компонент смонтирован. Пример для мониторинга (T3A):
 *
 *   <MapScene
 *     mode={sim.mode}
 *     vehicle={{ mode: sim.mode, position: sim.telemetry.position, state: sim.telemetry.stale ? 'stale' : 'live',
 *                label: sim.telemetry.stale ? `устарело · ${formatAge(sim.telemetry.age_s)}` : undefined }}
 *     planned={sim.planned ? { position: sim.planned.position } : null}
 *     hud={<MonitoringHud sim={sim} />}
 *     routeGeometry={sim.route_geometry}
 *     showZones={sim.mode === 'drone'}
 *   />
 */
import { useEffect, useId, useLayoutEffect, useMemo, type ReactNode } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { usePlan, useRequest, useRequestQueue, type AirRoute, type RequestRow } from '@/api/queries'
import { queueFiltersFromSearch, togglePointFilter, viewFromPath, type AppView } from '@/app/url'
import { droneRoutePatch, type DroneRouteChoice } from '@/features/planning/draft'
import { useWorkspace } from '@/features/workspace/store'
import type { Mode } from '@/shared/ui'
import type { LngLat } from './geometry'
import { showMapNotice } from './runtime'

/** Что делает клик по маркеру точки. */
export type PointClickMode = 'destination' | 'queueFilter' | 'none'

/** Маркер транспорта (мониторинг): положение задаёт панель, карта только рисует. */
export interface VehicleMarkerSpec {
  mode: Mode
  /** [lon, lat] */
  position: LngLat
  /** `stale` — связь потеряна: серый маркер с пунктирным кольцом (DESIGN §4.2). */
  state: 'live' | 'stale'
  /** Подпись у маркера: «устарело · 38 с». */
  label?: string
}

/** Расчётное положение по плану (при потере связи): контурный маркер «по плану · расчёт, не телеметрия». */
export interface PlannedMarkerSpec {
  position: LngLat
  label?: string
}

export interface Endpoints {
  originId: string | null
  destinationId: string | null
}

export interface MapSceneProps {
  /** Пункты А и Б. `null` — маршрут не показывать. */
  endpoints?: Endpoints | null
  /** Транспорт: определяет линию (воздух или дорога) и цвет. */
  mode?: Mode
  clickMode?: PointClickMode
  /** Свой обработчик клика по маркеру (заменяет действие `clickMode`). */
  onPointClick?: (pointId: string) => void
  /** Счётчики открытых заявок у маркеров (`open_count_by_point` из ответа API). `null` — не показывать. */
  counts?: Record<string, number> | null
  /** Точка, по которой сейчас отфильтрована очередь (маркер нажат). */
  activePointId?: string | null
  /** Подсвеченные точки (оба конца выбранной заявки). */
  highlight?: string[]
  /** Маркер транспорта вместо маркера прорисовки. */
  vehicle?: VehicleMarkerSpec | null
  planned?: PlannedMarkerSpec | null
  /** Своё содержимое HUD (мониторинг). `null` — HUD скрыт. */
  hud?: ReactNode | null
  /** Дополнительные строки легенды (мониторинг: последняя позиция, расчётное положение). */
  legend?: ReactNode
  /** Блок А/Б: можно менять · только чтение · скрыт. */
  endpointsControl?: 'edit' | 'readonly' | 'hidden'
  /**
   * Своя геометрия маршрута (симуляция): рисуется вместо запроса маршрута, без анимации прорисовки.
   * Новая линия один раз вписывается в кадр, как маршрут между пунктами; ответы опроса с той же линией кадр не трогают.
   */
  routeGeometry?: { type: 'LineString'; coordinates: LngLat[] } | null
  /** Зоны без связи на карте и строка о них в легенде. По умолчанию `true`; мониторинг не дрона — `false` (DESIGN §3.4). */
  showZones?: boolean
  /**
   * Маршрут дрона, если прямой пересекает зону без связи: на карте две ветки — выбранная синяя, другая серая.
   * `null` — веток нет, только прямая линия (очередь, журнал).
   */
  droneRoute?: DroneRouteChoice | null
  /** Клик по серой ветке — выбрать её. `null` — выбор только показывается (сохранённый расчёт, план). */
  onDroneRouteChange?: ((choice: DroneRouteChoice, air: AirRoute) => void) | null
}

export interface ResolvedScene {
  view: AppView
  endpoints: Endpoints | null
  mode: Mode
  clickMode: PointClickMode
  onPointClick: ((pointId: string) => void) | null
  counts: Record<string, number> | null
  activePointId: string | null
  highlight: string[]
  vehicle: VehicleMarkerSpec | null
  planned: PlannedMarkerSpec | null
  /** `undefined` — HUD по умолчанию (прорисовка маршрута). */
  hud: ReactNode | null | undefined
  legend: ReactNode
  endpointsControl: 'edit' | 'readonly' | 'hidden'
  routeGeometry: { type: 'LineString'; coordinates: LngLat[] } | null
  showZones: boolean
  droneRoute: DroneRouteChoice | null
  onDroneRouteChange: ((choice: DroneRouteChoice, air: AirRoute) => void) | null
  /** Заявка, к которой привязаны А и Б (очередь, план рейса): ручная смена А или Б снимает привязку. */
  boundRequest: RequestRow | null
}

// ── Слои переопределений ─────────────────────────────────────────────────

interface OverridesStore {
  layers: { id: string; props: MapSceneProps }[]
}

const useOverrides = create<OverridesStore>()(() => ({ layers: [] }))

function setLayer(id: string, props: MapSceneProps | null): void {
  const layers = useOverrides.getState().layers
  const i = layers.findIndex((l) => l.id === id)
  if (props === null) {
    if (i >= 0) useOverrides.setState({ layers: layers.filter((l) => l.id !== id) })
    return
  }
  const next = i >= 0 ? layers.map((l) => (l.id === id ? { id, props } : l)) : [...layers, { id, props }]
  useOverrides.setState({ layers: next })
}

/**
 * Переопределить сцену карты, пока компонент смонтирован. Заданные свойства (не `undefined`)
 * заменяют умолчания; при нескольких `<MapScene>` побеждает смонтированный позже.
 */
export function MapScene(props: MapSceneProps): null {
  const id = useId()
  useLayoutEffect(() => {
    setLayer(id, props)
  })
  useEffect(() => () => setLayer(id, null), [id])
  return null
}

function mergeOverrides(layers: OverridesStore['layers']): MapSceneProps {
  const out: MapSceneProps = {}
  for (const { props } of layers) {
    for (const [k, v] of Object.entries(props) as [keyof MapSceneProps, unknown][]) {
      if (v !== undefined) (out as Record<string, unknown>)[k] = v
    }
  }
  return out
}

// ── Сцена по умолчанию ───────────────────────────────────────────────────

function pairOf(o: string | null | undefined, d: string | null | undefined): Endpoints {
  return { originId: o ?? null, destinationId: d ?? null }
}

/** Пункты А и Б в свободном расчёте — из черновика. */
export function selectDraftEndpoints(s: { draft: { origin_id?: string | null; destination_id?: string | null } }): Endpoints {
  return pairOf(s.draft.origin_id, s.draft.destination_id)
}

/** Клик по ветке в свободном расчёте: выбор в черновик (связь по умолчанию — по новому маршруту). */
function chooseDraftDroneRoute(choice: DroneRouteChoice, air: AirRoute): void {
  const { draft, setDraft } = useWorkspace.getState()
  setDraft(droneRoutePatch(draft.infrastructure, air, draft.drone_route, choice))
}

/** Клик по ветке в плане рейса: выбор в условия плана. */
function choosePlanDroneRoute(choice: DroneRouteChoice, air: AirRoute): void {
  const { planScenario, setPlan } = useWorkspace.getState()
  if (!planScenario) return
  const patch = droneRoutePatch(planScenario.infrastructure, air, planScenario.drone_route, choice)
  setPlan({ planScenario: { ...planScenario, drone_route: choice, infrastructure: patch.infrastructure ?? planScenario.infrastructure } })
}

/** Сцена карты: умолчания по адресу и стору + переопределения `<MapScene>`. */
export function useMapScene(): ResolvedScene {
  const { pathname } = useLocation()
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const view = useMemo(() => viewFromPath(pathname), [pathname])
  const { draftEndpoints, selectedMode, planMode, setDraft, draftDroneRoute, planDroneRoute } = useWorkspace(
    useShallow((s) => ({
      draftEndpoints: `${s.draft.origin_id ?? ''}|${s.draft.destination_id ?? ''}`,
      selectedMode: s.selectedMode,
      planMode: s.planMode,
      setDraft: s.setDraft,
      draftDroneRoute: s.draft.drone_route ?? 'direct',
      planDroneRoute: s.planScenario ? s.planScenario.drone_route ?? 'direct' : null,
    })),
  )
  const overrides = mergeOverrides(useOverrides((s) => s.layers))

  const requestId = view.kind === 'queue' || view.kind === 'planPreview' ? view.requestId : null
  const request = useRequest(requestId)
  const planId = view.kind === 'plan' || view.kind === 'planMonitor' ? view.planId : null
  const plan = usePlan(planId)
  const filters = useMemo(() => queueFiltersFromSearch(search), [search])
  const queue = useRequestQueue(filters)

  const [dOrigin, dDestination] = draftEndpoints.split('|')
  const draft = pairOf(dOrigin || null, dDestination || null)
  const req = request.data && request.data.id === requestId ? request.data : null
  const planData = plan.data && plan.data.id === planId ? plan.data : null

  let base: Omit<ResolvedScene, 'view'>
  const common = {
    counts: null,
    activePointId: null,
    highlight: [],
    vehicle: null,
    planned: null,
    hud: undefined,
    legend: null,
    routeGeometry: null,
    showZones: true,
    boundRequest: null,
    onPointClick: null,
    droneRoute: null,
    onDroneRouteChange: null,
  } satisfies Partial<ResolvedScene>

  switch (view.kind) {
    case 'queue':
      base = {
        ...common,
        endpoints: req ? pairOf(req.origin_id, req.destination_id) : null,
        mode: selectedMode,
        clickMode: 'queueFilter',
        counts: queue.data?.open_count_by_point ?? null,
        activePointId: filters.pointId,
        highlight: req ? [req.origin_id, req.destination_id] : [],
        endpointsControl: 'edit',
        boundRequest: req,
      }
      break
    case 'planPreview':
      base = {
        ...common,
        endpoints: req ? pairOf(req.origin_id, req.destination_id) : null,
        mode: planMode,
        clickMode: 'none',
        highlight: req ? [req.origin_id, req.destination_id] : [],
        endpointsControl: 'edit',
        boundRequest: req,
        droneRoute: planDroneRoute,
        onDroneRouteChange: planDroneRoute ? choosePlanDroneRoute : null,
      }
      break
    case 'calc':
      base = {
        ...common,
        endpoints: draft,
        mode: selectedMode,
        clickMode: 'destination',
        endpointsControl: 'edit',
        droneRoute: draftDroneRoute,
        onDroneRouteChange: chooseDraftDroneRoute,
      }
      break
    case 'compare':
    case 'orderMonitor':
      base = {
        ...common,
        endpoints: draft,
        mode: selectedMode,
        clickMode: 'none',
        endpointsControl: 'readonly',
        droneRoute: draftDroneRoute,
      }
      break
    case 'plan':
    case 'planMonitor':
      base = {
        ...common,
        endpoints: planData ? pairOf(planData.forward.origin_id, planData.forward.destination_id) : null,
        mode: planData?.mode ?? planMode,
        clickMode: 'none',
        highlight: planData ? [planData.forward.origin_id, planData.forward.destination_id] : [],
        endpointsControl: 'readonly',
        droneRoute: planData ? planData.preview.selection.scenario.drone_route ?? 'direct' : null,
      }
      break
    default:
      base = { ...common, endpoints: null, mode: selectedMode, clickMode: 'none', endpointsControl: 'hidden' }
  }

  const merged: ResolvedScene = { view, ...base, ...(overrides as Partial<ResolvedScene>) }
  if (!merged.onPointClick && merged.clickMode !== 'none') {
    merged.onPointClick =
      merged.clickMode === 'queueFilter'
        ? (pointId) => navigate({ pathname, search: togglePointFilter(search, pointId).toString() }, { replace: true })
        : (pointId) => {
            // Пункт отправления с карты не меняется (§13.3): клик по нему — только подсказка.
            if (pointId === merged.endpoints?.originId) {
              showMapNotice('Это пункт отправления. Сменить его можно в поле «Пункт отправления»', 'info')
              return
            }
            setDraft({ destination_id: pointId })
          }
  }
  return merged
}

/** Для тестов: сбросить переопределения. */
export function resetMapSceneOverrides(): void {
  useOverrides.setState({ layers: [] })
}
