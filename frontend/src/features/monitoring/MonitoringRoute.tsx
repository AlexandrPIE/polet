/**
 * Режим «Мониторинг» (DESIGN §3.4, ARCHITECTURE §10, §15.7): `/orders/:id/monitor` и `/plans/:id/monitor`.
 *
 * Симуляция находится по источнику — расчёту (`OrderDetail.last_simulation`) или плану
 * (`PlanDetail.simulation`), поэтому экран переживает перезагрузку страницы. Нет симуляции —
 * предложение запустить. Всё, что показано о рейсе (положение, статусы, время, события), — из ответа API;
 * локально только доводка маркера между ответами и тикающий возраст сигнала.
 */
import { useQueryClient } from '@tanstack/react-query'
import { Activity, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMatch } from 'react-router'
import { isApiError } from '@/api/client'
import { useOrder, usePlan } from '@/api/queries'
import { Slot } from '@/app/shell'
import { MapScene, type Endpoints } from '@/features/map/scene'
import { useReducedMotion } from '@/shared/lib/motion'
import {
  Banner,
  Button,
  EmptyState,
  MODE_NAME,
  PanelBody,
  PanelFooter,
  PanelHeader,
  SimulationTag,
  Skeleton,
  type Mode,
} from '@/shared/ui'
import {
  DEFAULT_SPEEDUP,
  invalidatePlanSide,
  useSimulation,
  useSimulationControl,
  useStartOrderSimulation,
  useStartPlanSimulation,
  type SimControl,
  type Speedup,
} from './api'
import { ageNow, FLIGHT_STATUS_TEXT, requestsSignature, selectDisplay, type PrimaryAction } from './display'
import { FlightPanel, HONESTY_NOTE, SpeedupPicker, type PlanRequestRow } from './FlightPanel'
import { EventLog, LinkCard } from './LinkPanel'
import { MonitoringMap } from './MonitoringMap'

export function MonitoringRoute() {
  const plan = useMatch('/plans/:id/monitor')
  const order = useMatch('/orders/:id/monitor')
  if (plan?.params.id) return <PlanMonitor key={plan.params.id} idParam={plan.params.id} />
  if (order?.params.id) return <OrderMonitor key={order.params.id} orderId={order.params.id} />
  return null
}

// ── Источник симуляции ───────────────────────────────────────────────────

interface MonitorSource {
  isPlan: boolean
  title: string
  loading: boolean
  /** Источник не загрузился (не найден, нет связи с сервером). */
  loadError: unknown
  retryLoad: () => void
  simId: string | null
  endpoints: Endpoints | null
  mode: Mode | null
  /** Почему симуляцию нельзя запустить (план отменён). */
  unavailable: string | null
  start: (speedup: Speedup) => void
  starting: boolean
  startError: unknown
  /** Названия грузов заявок плана по номеру. */
  cargoNames: Record<number, string>
}

function OrderMonitor({ orderId }: { orderId: string }) {
  const order = useOrder(orderId)
  const start = useStartOrderSimulation(orderId)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const detail = order.data && order.data.id === orderId ? order.data : null
  const base = detail?.scenarios.find((s) => s.kind === 'base') ?? null
  const inputs = base?.inputs
  const source: MonitorSource = {
    isPlan: false,
    title: detail?.title ?? 'Расчёт',
    loading: order.isPending,
    loadError: order.error,
    retryLoad: () => void order.refetch(),
    simId: createdId ?? detail?.last_simulation?.id ?? null,
    endpoints: inputs?.origin_id && inputs.destination_id ? { originId: inputs.origin_id, destinationId: inputs.destination_id } : null,
    mode: 'drone',
    unavailable: detail && !base ? 'У расчёта нет базового сценария — симуляция недоступна' : null,
    start: (speedup) => {
      if (!base) return
      start.mutate({ scenarioId: base.id, speedup }, { onSuccess: (view) => setCreatedId(view.id) })
    },
    starting: start.isPending,
    startError: start.error,
    cargoNames: {},
  }
  return <MonitorScreen source={source} />
}

function PlanMonitor({ idParam }: { idParam: string }) {
  const planId = Number(idParam)
  const valid = Number.isInteger(planId) && planId > 0
  const plan = usePlan(valid ? planId : null)
  const start = useStartPlanSimulation(valid ? planId : 0)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const detail = plan.data && plan.data.id === planId ? plan.data : null
  const cargoNames: Record<number, string> = {}
  if (detail) {
    cargoNames[detail.forward.id] = detail.forward.cargo.name
    if (detail.return_request) cargoNames[detail.return_request.id] = detail.return_request.cargo.name
  }
  const source: MonitorSource = {
    isPlan: true,
    title: `План № ${idParam}`,
    loading: valid && plan.isPending,
    loadError: valid ? plan.error : new Error(`Плана № ${idParam} нет`),
    retryLoad: () => void plan.refetch(),
    simId: createdId ?? detail?.simulation?.id ?? null,
    endpoints: detail ? { originId: detail.forward.origin_id, destinationId: detail.forward.destination_id } : null,
    mode: detail?.mode ?? null,
    unavailable: detail?.status === 'cancelled' ? 'План отменён — симуляция недоступна' : null,
    start: (speedup) => start.mutate({ speedup }, { onSuccess: (view) => setCreatedId(view.id) }),
    starting: start.isPending,
    startError: start.error,
    cargoNames,
  }
  return <MonitorScreen source={source} />
}

// ── Экран ────────────────────────────────────────────────────────────────

function errorText(error: unknown): string | null {
  if (!error) return null
  if (isApiError(error)) return error.message
  return error instanceof Error ? error.message : 'Не удалось выполнить действие'
}

/** Текущее время, обновляется раз в секунду, пока `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function pendingOf(control: SimControl | undefined): PrimaryAction | 'speedup' | 'connection' | null {
  if (!control) return null
  return control.kind
}

function MonitorScreen({ source }: { source: MonitorSource }) {
  const client = useQueryClient()
  const reduced = useReducedMotion()
  const query = useSimulation(source.simId)
  const sim = query.data && query.data.id === source.simId ? query.data : null
  const control = useSimulationControl(source.simId, { isPlan: source.isPlan })
  const [speedupChoice, setSpeedupChoice] = useState<Speedup | null>(null)
  // По умолчанию камера следует за транспортом; переключатель в панели рейса выключает.
  const [follow, setFollow] = useState(true)

  const display = sim ? selectDisplay(sim) : null
  const now = useNow(Boolean(display?.lost))
  const ageS = sim ? ageNow(sim.telemetry.age_s, query.dataUpdatedAt, now) : 0
  const speedup = speedupChoice ?? sim?.clock.speedup ?? DEFAULT_SPEEDUP

  // Симуляция плана меняет заявки и сам план: при смене состояний перечитываем очередь и планы (§15.7).
  const signature = source.isPlan && sim ? `${sim.status}|${requestsSignature(sim)}` : ''
  const prevSignature = useRef(signature)
  useEffect(() => {
    if (signature && prevSignature.current && signature !== prevSignature.current) void invalidatePlanSide(client)
    prevSignature.current = signature
  }, [signature, client])

  const run = (c: SimControl) => control.mutate(c, { onSuccess: () => setSpeedupChoice(null) })
  const onAction = (action: PrimaryAction) => {
    if (!sim) return
    if (action === 'pause') run({ kind: 'pause' })
    else if (action === 'start') run({ kind: 'start', speedup })
    else if (action === 'resume') run({ kind: 'resume', speedup: speedup !== sim.clock.speedup ? speedup : undefined })
    else run({ kind: 'restart', speedup })
  }
  const onSpeedup = (value: Speedup) => {
    setSpeedupChoice(value)
    if (sim?.status === 'running' && value !== sim.clock.speedup) run({ kind: 'speedup', speedup: value })
  }

  const pending = control.isPending ? pendingOf(control.variables) : null
  const notFound = isApiError(query.error) && query.error.code === 'not_found'
  const title = source.title
  const mode = sim?.mode ?? source.mode

  let left: ReactNode
  if (source.loading || (source.simId && query.isPending && !notFound)) {
    left = (
      <PanelBody>
        <PanelHeader eyebrow={title} title="Рейс" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-48 w-full" />
      </PanelBody>
    )
  } else if (source.loadError) {
    left = (
      <PanelBody>
        <PanelHeader eyebrow="Мониторинг" title="Рейс" />
        <Banner
          tone="fail"
          role="alert"
          action={
            isApiError(source.loadError) && source.loadError.isNetwork ? (
              <Button icon={<RotateCcw aria-hidden className="size-3.5" />} onClick={source.retryLoad}>
                Повторить
              </Button>
            ) : null
          }
        >
          {errorText(source.loadError)}
        </Banner>
      </PanelBody>
    )
  } else if (sim && display) {
    const requests: PlanRequestRow[] = sim.requests.map((r) => ({ ...r, cargo: source.cargoNames[r.id] ?? null }))
    left = (
      <FlightPanel
        title={title}
        sim={sim}
        display={display}
        speedup={speedup}
        onSpeedup={onSpeedup}
        follow={follow}
        onFollow={setFollow}
        onAction={onAction}
        pending={pending === 'connection' ? null : pending}
        error={errorText(control.error) ?? (query.isError ? `${errorText(query.error)}. Показано последнее полученное состояние` : null)}
        requests={requests}
      />
    )
  } else if (query.isError && !notFound) {
    left = (
      <PanelBody>
        <PanelHeader eyebrow={title} title="Рейс" />
        <Banner
          tone="fail"
          role="alert"
          action={
            <Button icon={<RotateCcw aria-hidden className="size-3.5" />} onClick={() => void query.refetch()}>
              Повторить
            </Button>
          }
        >
          {errorText(query.error)}
        </Banner>
      </PanelBody>
    )
  } else {
    left = (
      <>
        <PanelBody>
          <PanelHeader eyebrow={title} title="Рейс" />
          <EmptyState icon={<Activity aria-hidden className="size-5" />} title={source.unavailable ?? 'Симуляция не запущена'}>
            {source.unavailable ? null : (
              <>
                {HONESTY_NOTE} Модельное время идёт с выбранным ускорением; события рейса появятся в журнале.
              </>
            )}
          </EmptyState>
          {source.unavailable ? null : (
            <div className="grid gap-1.5">
              <span className="type-label">Ускорение модельного времени</span>
              <SpeedupPicker value={speedup} onChange={setSpeedupChoice} disabled={source.starting} />
            </div>
          )}
        </PanelBody>
        {source.unavailable ? null : (
          <PanelFooter>
            {source.startError ? (
              <Banner tone="fail" role="alert">
                {errorText(source.startError)}
              </Banner>
            ) : null}
            <Button variant="primary" size="l" loading={source.starting} onClick={() => source.start(speedup)}>
              Запустить симуляцию
            </Button>
          </PanelFooter>
        )}
      </>
    )
  }

  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">Мониторинг · {title}</span>
        {/* Ускорение — в HUD на карте; в шапке только метка симуляции. */}
        <SimulationTag>симуляция рейса</SimulationTag>
      </Slot>

      <Slot name="left">{left}</Slot>

      <Slot name="right">
        <PanelBody>
          <PanelHeader eyebrow="Мониторинг" title={sim && sim.mode === 'drone' ? 'Связь и события' : 'События рейса'} />
          {sim && display && sim.mode === 'drone' ? (
            <LinkCard
              sim={sim}
              display={display}
              ageS={ageS}
              pending={pending === 'connection'}
              onToggle={() => run({ kind: 'connection', state: display.lost ? 'online' : 'lost' })}
            />
          ) : null}
          {sim && display && sim.mode !== 'drone' ? (
            <p className="type-hint">
              Имитация потери связи и модельные зоны без связи показываются только для дрона.
            </p>
          ) : null}
          <EventLog sim={sim} />
        </PanelBody>
      </Slot>

      {sim && display ? (
        <MonitoringMap sim={sim} display={display} ageS={ageS} follow={follow} reduced={reduced} />
      ) : source.endpoints ? (
        <MapScene endpoints={source.endpoints} mode={mode ?? undefined} clickMode="none" endpointsControl="readonly" showZones={(mode ?? 'drone') === 'drone'} />
      ) : null}

      {sim && display ? (
        <span className="sr-only" aria-live="polite">
          {`${MODE_NAME[sim.mode]}: ${display.lost ? 'связь потеряна' : FLIGHT_STATUS_TEXT[display.flightStatus].toLowerCase()}`}
        </span>
      ) : null}
    </>
  )
}
