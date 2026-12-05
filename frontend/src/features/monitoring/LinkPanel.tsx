/**
 * Правая панель мониторинга (DESIGN §3.4): карточка «Связь» (только для дрона) и журнал событий.
 */
import { ScrollText } from 'lucide-react'
import { cn } from '@/shared/lib/cn'
import { formatAge, formatCoords, formatModelTime } from '@/shared/lib/format'
import { Button, Card, Chip, EmptyState, SectionTitle } from '@/shared/ui'
import type { SimEvent, SimulationView } from './api'
import { eventsNewestFirst, eventTimeText, signalTimeText, type MonitorDisplay } from './display'

export const LATE_MARK = 'получено после восстановления связи'

function KV({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="type-label">{label}</dt>
      <dd className={cn('text-right text-[13px] leading-[18px] font-[550] text-ink', mono && 'type-mono')}>{children}</dd>
    </>
  )
}

export function LinkCard({
  sim,
  display,
  ageS,
  pending,
  onToggle,
}: {
  sim: SimulationView
  display: MonitorDisplay
  ageS: number
  pending: boolean
  onToggle: () => void
}) {
  const lost = display.lost
  const [lon, lat] = sim.telemetry.position
  return (
    <Card as="section" aria-label="Связь" tone={lost ? 'alert' : 'default'}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-section text-ink">Связь</h3>
        <Chip tone={lost ? 'fail' : 'ok'}>{lost ? 'Потеряна' : 'В норме'}</Chip>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
        <KV label="Последний сигнал">
          {signalTimeText(sim)} · {lost ? <span aria-live="off">{formatAge(ageS)} назад</span> : 'на связи'}
        </KV>
        <KV label="Последняя позиция" mono>
          {formatCoords(lat, lon)}
        </KV>
        <KV label="Модельное время сигнала" mono>
          {formatModelTime(display.signalModelTimeS)}
        </KV>
      </dl>
      <Button block loading={pending} onClick={onToggle} variant={lost ? 'primary' : 'secondary'}>
        {lost ? 'Восстановить связь' : 'Имитировать потерю связи'}
      </Button>
      <p className="type-hint">
        Потеря связи — имитация. Модель продолжает рейс, а интерфейс показывает только последние полученные данные; события за время
        без связи придут после восстановления.
      </p>
    </Card>
  )
}

function eventClass(e: SimEvent): string {
  if (e.type === 'link_lost') return 'font-semibold text-fail'
  if (e.type === 'link_restored') return 'font-semibold text-ink'
  if (e.type === 'simulation_stopped') return 'font-semibold text-ink'
  return 'text-ink'
}

export function EventLog({ sim }: { sim: SimulationView | null }) {
  const events = sim ? eventsNewestFirst(sim.events) : []
  return (
    <section aria-labelledby="sim-log-title" className="grid min-h-0 gap-1.5">
      <SectionTitle hint={sim?.start_at ? 'Новые сверху · время часов сценария' : 'Новые сверху · модельное время от начала'}>
        <span id="sim-log-title">Журнал событий</span>
      </SectionTitle>
      {events.length === 0 ? (
        <EmptyState icon={<ScrollText aria-hidden className="size-5" />} title="Событий пока нет">
          События появятся после запуска симуляции.
        </EmptyState>
      ) : (
        <ol className="grid gap-0.5">
          {events.map((e) => (
            <li key={e.seq} className={cn('grid grid-cols-[4.25rem_minmax(0,1fr)] gap-2 rounded-[8px] px-1.5 py-1', e.late && 'bg-risk-bg')}>
              <time className="type-mono text-ink-3 tabular-nums">{eventTimeText(e, sim?.start_at ?? null)}</time>
              <span className="text-[13px] leading-[18px]">
                <span className={eventClass(e)}>{e.message}</span>
                {e.late ? (
                  <span className="mt-0.5 block">
                    <Chip tone="risk" icon={false}>
                      {LATE_MARK}
                    </Chip>
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
