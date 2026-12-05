/**
 * Что показывает экран мониторинга — чистые функции над ответом `SimulationView` (ARCHITECTURE §10,
 * DESIGN §3.4). Здесь нет расчёта: положение, статусы и время берутся из ответа API; локально только
 * выбираются подписи и тикает возраст сигнала между ответами (отображение).
 */
import { formatAge, formatAt, formatClock, formatClockAt, formatModelTime } from '@/shared/lib/format'
import type { Mode } from '@/shared/ui'
import type { FlightStatus, PhaseKind, SimEvent, SimStatus, SimulationView, Speedup, Telemetry } from './api'

// ── Подписи ──────────────────────────────────────────────────────────────

export const SIM_STATUS_TEXT: Record<SimStatus, string> = {
  created: 'Не запущена',
  running: 'Идёт',
  paused: 'Пауза',
  completed: 'Завершена',
  stopped: 'Остановлена',
}

export const FLIGHT_STATUS_TEXT: Record<FlightStatus, string> = {
  planned: 'Запланирован',
  preparing: 'Подготовка',
  to_site: 'Доставка на площадку',
  arrived: 'Прибыл',
  waiting_return: 'Ожидание обратного груза',
  returning: 'Обратный рейс',
  completed: 'Завершён',
  stopped: 'Остановлен',
}

/** Цепочка состояний рейса (SPEC §10), без «Остановлен» — он добавляется, только если рейс остановлен. */
export const FLIGHT_CHAIN: readonly FlightStatus[] = [
  'planned',
  'preparing',
  'to_site',
  'arrived',
  'waiting_return',
  'returning',
  'completed',
]

export function phaseText(phase: PhaseKind, mode: Mode): string {
  const air = mode !== 'car'
  switch (phase) {
    case 'prep':
      return 'подготовка транспорта'
    case 'wait_forward':
      return 'ожидание готовности груза'
    case 'outbound':
      return air ? 'полёт к площадке' : 'в пути к площадке'
    case 'unload':
      return 'передача прямого груза'
    case 'site_charge':
      return 'зарядка на площадке'
    case 'wait_return':
      return 'ожидание обратного груза'
    case 'load':
      return 'погрузка обратного груза'
    case 'inbound':
      return air ? 'обратный полёт' : 'обратный путь'
    case 'handover':
      return 'передача груза на базе'
    case 'service':
      return 'обслуживание после рейса'
  }
}

export const FORWARD_CARGO_TEXT: Record<Telemetry['forward_cargo'], string> = {
  waiting: 'Ожидает отправки',
  in_transit: 'В пути',
  delivered: 'Доставлен',
}

export const RETURN_CARGO_TEXT: Record<Telemetry['return_cargo'], string> = {
  none: 'Нет обратного груза',
  awaiting_ready: 'Ожидает готовности',
  awaiting_loading: 'Ожидает загрузки',
  returning: 'Возвращается',
  handed_over: 'Передан',
}

// ── Цепочка состояний ─────────────────────────────────────────────────────

export type StepState = 'done' | 'current' | 'todo'

export interface ChainStep {
  status: FlightStatus
  label: string
  state: StepState
}

/**
 * Шаги цепочки с отметкой текущего. Пройденные — те, что стоят в цепочке раньше текущего
 * (в пределах текущего цикла). Остановленный рейс — отдельный последний шаг «Остановлен».
 */
export function flightChain(current: FlightStatus): ChainStep[] {
  if (current === 'stopped') {
    return [
      ...FLIGHT_CHAIN.map((status) => ({ status, label: FLIGHT_STATUS_TEXT[status], state: 'todo' as const })),
      { status: 'stopped', label: FLIGHT_STATUS_TEXT.stopped, state: 'current' },
    ]
  }
  const at = FLIGHT_CHAIN.indexOf(current)
  return FLIGHT_CHAIN.map((status, i) => ({
    status,
    label: FLIGHT_STATUS_TEXT[status],
    state: i < at ? 'done' : i === at ? 'current' : 'todo',
  }))
}

// ── Выбор отображаемого состояния ────────────────────────────────────────

export interface MonitorDisplay {
  /** Связь в симуляции потеряна: показываем только последнее полученное. */
  lost: boolean
  /** Положение маркера — последняя ПОЛУЧЕННАЯ позиция [lon, lat]. */
  position: [number, number]
  vehicleState: 'live' | 'stale'
  /** Статус рейса по последним полученным данным. */
  flightStatus: FlightStatus
  phase: PhaseKind | null
  cycleIndex: number | null
  /** Расчётное положение по плану — только при потере связи (вычисление, не телеметрия). */
  planned: { position: [number, number]; routeFraction: number | null } | null
  /** Модельное время симуляции (часы модели идут и при потере связи). */
  modelTimeS: number
  /** Модельное время последнего полученного снимка. */
  signalModelTimeS: number
  /** Доля пройденного модельного времени 0…1 для полосы HUD (по полученным данным). */
  progress: number | null
}

export function selectDisplay(sim: SimulationView): MonitorDisplay {
  const t = sim.telemetry
  const lost = sim.link.state === 'lost' || t.stale
  const end = sim.clock.model_end_s
  const shownTime = lost ? t.model_time_s : sim.clock.model_time_s
  return {
    lost,
    position: t.position,
    vehicleState: t.stale ? 'stale' : 'live',
    flightStatus: t.flight_status,
    phase: t.phase,
    cycleIndex: t.cycle_index,
    planned: lost && sim.planned ? { position: sim.planned.position, routeFraction: sim.planned.route_fraction } : null,
    modelTimeS: sim.clock.model_time_s,
    signalModelTimeS: t.model_time_s,
    progress: end > 0 ? Math.min(1, Math.max(0, shownTime / end)) : null,
  }
}

// ── Управление ───────────────────────────────────────────────────────────

export type PrimaryAction = 'start' | 'pause' | 'resume' | 'restart'

export interface Controls {
  primary: PrimaryAction
  primaryLabel: string
  /** «Повторный запуск» отдельной кнопкой (когда главная — не он). */
  restart: boolean
}

export function controlsFor(status: SimStatus): Controls {
  switch (status) {
    case 'created':
      return { primary: 'start', primaryLabel: 'Запуск', restart: false }
    case 'running':
      return { primary: 'pause', primaryLabel: 'Пауза', restart: true }
    case 'paused':
      return { primary: 'resume', primaryLabel: 'Продолжить', restart: true }
    case 'completed':
      return { primary: 'restart', primaryLabel: 'Повторный запуск', restart: false }
    case 'stopped':
      return { primary: 'restart', primaryLabel: 'Запустить заново', restart: false }
  }
}

/** Когда применится выбранное ускорение. `null` — применяется сразу. */
export function speedupHint(status: SimStatus, selected: Speedup, current: Speedup): string | null {
  if (selected === current || status === 'running') return null
  if (status === 'created') return `Ускорение ×${selected} применится при запуске`
  if (status === 'paused') return `Ускорение ×${selected} применится при продолжении`
  return `Ускорение ×${selected} применится при повторном запуске`
}

// ── Время ─────────────────────────────────────────────────────────────────

/** Модельное время и ускорение — всегда рядом: «00:17:20 · ускорение ×60». */
export function modelTimeText(modelTimeS: number, speedup: Speedup): string {
  return `${formatModelTime(modelTimeS)} · ускорение ×${speedup}`
}

/** Время события в журнале: у плана — время часов сценария, у расчёта — модельное от начала. */
export function eventTimeText(event: SimEvent, startAt: string | null): string {
  if (startAt) {
    const at = event.payload['at']
    return typeof at === 'string' ? formatAt(at) : formatClockAt(startAt, event.model_time_s)
  }
  return formatModelTime(event.model_time_s)
}

/** Время последнего сигнала: у плана — по часам сценария, у расчёта — настенное время получения. */
export function signalTimeText(sim: SimulationView): string {
  return sim.start_at
    ? formatClockAt(sim.start_at, sim.telemetry.model_time_s)
    : formatClock(sim.telemetry.received_at, { withSeconds: true })
}

/** Возраст сигнала сейчас: `age_s` из ответа + сколько прошло с его получения (локальный счётчик). */
export function ageNow(ageS: number, receivedAtMs: number, nowMs: number): number {
  return ageS + Math.max(0, nowMs - receivedAtMs) / 1000
}

/** Текст плашки потери связи (DESIGN §3.4). */
export function lostBannerParts(sim: SimulationView, ageS: number): { title: string; detail: string; age: string } {
  return {
    title: 'Связь потеряна (симуляция).',
    detail: `Показана последняя полученная позиция · ${signalTimeText(sim)}`,
    age: `${formatAge(ageS)} назад`,
  }
}

/** Подпись устаревшего маркера: «устарело · 38 с». */
export function staleLabel(ageS: number): string {
  return `устарело · ${formatAge(ageS)}`
}

/** События журнала — новые сверху (по порядку возникновения). */
export function eventsNewestFirst(events: readonly SimEvent[]): SimEvent[] {
  return [...events].sort((a, b) => b.seq - a.seq)
}

/** Подпись состояния рейса для HUD и объявлений. */
export function hudStatusText(sim: SimulationView, d: MonitorDisplay): string {
  if (d.lost) return 'связь потеряна'
  if (sim.status === 'stopped') return 'остановлена'
  return FLIGHT_STATUS_TEXT[d.flightStatus].toLowerCase()
}

/** Ключ состава заявок в ответе — для инвалидации очереди при смене состояний. */
export function requestsSignature(sim: SimulationView | undefined): string {
  return sim ? sim.requests.map((r) => `${r.id}:${r.direction}:${r.state}`).join('|') : ''
}
