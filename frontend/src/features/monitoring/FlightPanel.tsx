/**
 * Левая панель «Рейс» (DESIGN §3.4): цепочка состояний с отметкой текущего, статусы грузов,
 * модельное время с ускорением (у плана — ещё время часов), состояния заявок плана, управление.
 */
import { Check } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { formatClockAt, formatDuration, formatMass, formatModelTime } from '@/shared/lib/format'
import {
  Banner,
  Button,
  Card,
  Chip,
  PanelBody,
  PanelFooter,
  PanelHeader,
  RequestStateChip,
  SectionTitle,
  SegmentedControl,
  SimulationTag,
  Switch,
  type ChipTone,
} from '@/shared/ui'
import { SPEEDUPS, type SimStatus, type SimulationView, type Speedup } from './api'
import {
  controlsFor,
  flightChain,
  FORWARD_CARGO_TEXT,
  phaseText,
  RETURN_CARGO_TEXT,
  SIM_STATUS_TEXT,
  speedupHint,
  type MonitorDisplay,
  type PrimaryAction,
} from './display'

export const HONESTY_NOTE = 'Симуляция по расписанию расчёта: это не реальный полёт и не телеметрия реального аппарата.'

const STATUS_TONE: Record<SimStatus, ChipTone> = {
  created: 'nodata',
  running: 'ok',
  paused: 'risk',
  completed: 'ok',
  stopped: 'fail',
}

export interface PlanRequestRow {
  id: number
  direction: 'forward' | 'return'
  state: 'open' | 'assigned' | 'in_transit' | 'delivered' | 'cancelled'
  cargo: string | null
}

export function SpeedupPicker({ value, onChange, disabled }: { value: Speedup; onChange: (v: Speedup) => void; disabled?: boolean }) {
  return (
    <SegmentedControl
      aria-label="Ускорение модельного времени"
      value={String(value)}
      onValueChange={(v) => onChange(Number(v) as Speedup)}
      disabled={disabled}
      options={SPEEDUPS.map((s) => ({ value: String(s), label: `×${s}`, ariaLabel: `Ускорение ×${s}` }))}
    />
  )
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="type-label">{label}</span>
      <span className="text-right text-[13px] leading-[18px] font-[550] text-ink">{children}</span>
    </div>
  )
}

export interface FlightPanelProps {
  title: ReactNode
  sim: SimulationView
  display: MonitorDisplay
  speedup: Speedup
  onSpeedup: (v: Speedup) => void
  follow: boolean
  onFollow: (v: boolean) => void
  onAction: (action: PrimaryAction) => void
  pending: PrimaryAction | 'speedup' | null
  error: string | null
  requests: PlanRequestRow[]
}

export function FlightPanel({ title, sim, display, speedup, onSpeedup, follow, onFollow, onAction, pending, error, requests }: FlightPanelProps) {
  const controls = controlsFor(sim.status)
  const chain = flightChain(display.flightStatus)
  const hint = speedupHint(sim.status, speedup, sim.clock.speedup)
  const busy = pending !== null
  const t = sim.telemetry

  return (
    <>
      <PanelBody>
        <PanelHeader eyebrow={title} title="Рейс" aside={<SimulationTag />} />
        <p className="type-hint">{HONESTY_NOTE}</p>

        {sim.status === 'stopped' ? (
          <Banner tone="risk" title="Остановлена.">
            Сервер перезапускался, поэтому симуляция остановлена. Журнал сохранён; рейс можно запустить заново с начала.
          </Banner>
        ) : null}
        {sim.status === 'completed' ? <Banner tone="ok">Рейс по модели завершён.</Banner> : null}

        <Card>
          <div className="flex items-center justify-between gap-2">
            <span className="type-label">Модельное время</span>
            <Chip tone={STATUS_TONE[sim.status]}>{SIM_STATUS_TEXT[sim.status]}</Chip>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="type-card-number font-mono text-ink tabular-nums">{formatModelTime(display.modelTimeS)}</span>
            <span className="text-[13px] leading-[18px] font-semibold text-ink-2">Ускорение ×{sim.clock.speedup}</span>
          </div>
          {sim.start_at ? (
            <div className="type-secondary text-ink-2">
              <span className="type-mono text-ink">{formatClockAt(sim.start_at, display.modelTimeS)}</span> · часы сценария · прошло{' '}
              {formatDuration(display.modelTimeS)}
            </div>
          ) : null}
          <div className="type-secondary text-ink-2">
            {display.cycleIndex !== null ? `Цикл ${display.cycleIndex} из ${sim.cycles_count}` : `Циклов: ${sim.cycles_count}`}
            {display.phase ? ` · ${phaseText(display.phase, sim.mode)}` : ''}
          </div>
          <SpeedupPicker value={speedup} onChange={onSpeedup} disabled={busy} />
          {hint ? <p className="type-hint">{hint}</p> : null}
        </Card>

        <section aria-labelledby="flight-chain-title" className="grid gap-1.5">
          <SectionTitle hint={display.lost ? 'По последним полученным данным' : undefined}>
            <span id="flight-chain-title">Состояние рейса</span>
          </SectionTitle>
          <ol className="grid gap-0.5">
            {chain.map((step) => (
              <li
                key={step.status}
                aria-current={step.state === 'current' ? 'step' : undefined}
                className={cn(
                  'flex items-center gap-2.5 px-2 py-[3px] text-[13px] leading-[18px]',
                  step.state === 'current' && 'bg-blue-soft font-semibold text-ink',
                  step.state === 'done' && 'text-ink-2',
                  step.state === 'todo' && 'text-ink-3',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'grid size-3.5 shrink-0 place-items-center rounded-full',
                    step.state === 'done' && 'bg-blue-deep text-white',
                    step.state === 'current' && (step.status === 'stopped' ? 'bg-fail' : 'bg-blue-deep') + ' shadow-[0_0_0_3px_var(--blue-ring)]',
                    step.state === 'todo' && 'border border-gray-300 bg-field',
                  )}
                >
                  {step.state === 'done' ? <Check className="size-2.5" strokeWidth={3} /> : null}
                </span>
                <span className="min-w-0 flex-1">{step.label}</span>
                {step.state === 'current' ? <span className="type-label text-blue">сейчас</span> : null}
                {step.state === 'done' ? <span className="sr-only">пройдено</span> : null}
              </li>
            ))}
          </ol>
        </section>

        <section aria-label="Грузы" className="grid gap-1.5">
          <SectionTitle>Грузы</SectionTitle>
          <Row label="Прямой груз">
            {FORWARD_CARGO_TEXT[t.forward_cargo]}
            {t.forward_delivered_kg != null && t.forward_delivered_kg > 0 && t.forward_cargo !== 'delivered'
              ? ` · передано ${formatMass(t.forward_delivered_kg)}`
              : ''}
          </Row>
          <Row label="Обратный груз">
            {RETURN_CARGO_TEXT[t.return_cargo]}
            {t.return_handed_over_kg > 0 ? ` · передано ${formatMass(t.return_handed_over_kg)}` : ''}
          </Row>
        </section>

        {requests.length > 0 ? (
          <section aria-label="Заявки плана" className="grid gap-1.5">
            <SectionTitle hint="По полученным событиям рейса">Заявки</SectionTitle>
            <ul className="grid gap-1">
              {requests.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 border border-field-line bg-field px-2.5 py-1.5">
                  <span className="min-w-0 truncate text-[13px] leading-[18px] text-ink">
                    <b className="font-semibold">№ {r.id}</b>
                    <span className="text-ink-2">
                      {' '}
                      · {r.direction === 'forward' ? 'туда' : 'обратно'}
                      {r.cargo ? ` · ${r.cargo}` : ''}
                    </span>
                  </span>
                  <RequestStateChip state={r.state} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <Switch
          checked={follow}
          onCheckedChange={onFollow}
          label="Камера следует за транспортом"
          description="Центр карты — на маркере"
        />
      </PanelBody>
      <PanelFooter>
        {error ? (
          <Banner tone="fail" role="alert">
            {error}
          </Banner>
        ) : null}
        <div className={cn('grid gap-2', controls.restart && 'grid-cols-2')}>
          <Button
            variant="primary"
            size="l"
            loading={pending === controls.primary}
            disabled={busy}
            onClick={() => onAction(controls.primary)}
          >
            {controls.primaryLabel}
          </Button>
          {controls.restart ? (
            <Button size="l" loading={pending === 'restart'} disabled={busy} onClick={() => onAction('restart')}>
              Повторный запуск
            </Button>
          ) : null}
        </div>
      </PanelFooter>
    </>
  )
}
