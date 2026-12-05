/**
 * Подробности рейса (`/analytics/flights/:id`, ARCHITECTURE §16.4): правая панель отчёта и маршрут на карте.
 *
 * Карта — без затемнения: линия маршрута рейса, пункты А и Б; при потерянной связи — серый маркер последнего
 * известного положения. Панель: итог и пояснение, плановое и фактическое время, все связанные заявки с итогом
 * каждого груза, модельный эффект (для аварийной детали), история событий. Отсутствующее — «Нет данных».
 * «К аналитике» возвращает отчёт с тем же фильтром и поиском (они в адресе).
 */
import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { Slot } from '@/app/shell'
import type { LngLat } from '@/features/map/geometry'
import { MapScene } from '@/features/map/scene'
import { cn } from '@/shared/lib/cn'
import {
  formatAtDate,
  formatAtDay,
  formatCoords,
  formatDuration,
  formatDurationDelta,
  formatMass,
  formatRub,
  NO_DATA,
} from '@/shared/lib/format'
import { Skeleton } from '@/shared/ui'
import { useFlight, type FlightCargo, type FlightDetail } from './api'
import { CARGO_OUTCOME_TEXT, isNotableEvent, PRIORITY_TEXT } from './display'
import { OutcomeBadge, SimBadge } from './parts'

export function FlightDetailRoute() {
  const { id = '' } = useParams()
  const { search } = useLocation()
  const flight = useFlight(id)
  const back = { pathname: '/analytics', search }
  const f = flight.data

  return (
    <>
      <Slot name="topbarCenter">
        <span>Аналитика полётов · {f ? `рейс ${f.code}` : 'рейс'}</span>
      </Slot>
      <Slot name="right">
        <div className="report-glass flex h-full min-h-0 flex-col text-report-ink">
          <div className="flex items-center gap-2 border-b border-report-sep px-4 py-2.5">
            <Link
              to={back}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-report-accent hover:underline focus-visible:outline-2 focus-visible:outline-report-accent"
            >
              <ArrowLeft aria-hidden className="size-4" /> К аналитике
            </Link>
          </div>
          <div className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-6">
            {flight.isPending ? (
              <div className="grid gap-3" aria-busy="true">
                <Skeleton className="h-16" />
                <Skeleton className="h-40" />
                <Skeleton className="h-64" />
              </div>
            ) : flight.isError ? (
              <p role="alert" className="border border-report-fail bg-report-fail-bg px-3 py-2 text-[13.5px] text-report-fail">
                {flight.error instanceof Error ? flight.error.message : 'Не удалось загрузить рейс'}
              </p>
            ) : (
              <Detail f={flight.data} />
            )}
          </div>
        </div>
      </Slot>
      {f ? <FlightMap f={f} /> : null}
    </>
  )
}

function FlightMap({ f }: { f: FlightDetail }) {
  const lost = f.link.state === 'lost' && f.link.last_position
  return (
    <MapScene
      endpoints={{ originId: f.origin_id, destinationId: f.destination_id }}
      mode="drone"
      clickMode="none"
      endpointsControl="readonly"
      highlight={[f.origin_id, f.destination_id]}
      routeGeometry={f.route_geometry ? (f.route_geometry as { type: 'LineString'; coordinates: LngLat[] }) : null}
      droneRoute={null}
      vehicle={
        lost
          ? {
              mode: 'drone',
              position: f.link.last_position as LngLat,
              state: 'stale',
              label: `последнее положение · ${formatAtDay(f.link.last_update_at)}`,
            }
          : null
      }
      hud={null}
    />
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] gap-2 py-1 text-[13px] leading-[18px]">
      <dt className="text-report-ink-3">{label}</dt>
      <dd className="min-w-0 text-report-ink">{children}</dd>
    </div>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-1.5 border-t border-report-sep pt-3">
      <h3 className="text-[14px] leading-5 font-semibold text-report-ink">{title}</h3>
      {children}
    </section>
  )
}

function Detail({ f }: { f: FlightDetail }) {
  const cargo = [...f.forward, ...f.return_cargo]
  return (
    <div className="grid gap-3">
      <header className="grid gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[20px] leading-7 font-semibold">Рейс {f.code}</h2>
          <OutcomeBadge outcome={f.outcome} />
        </div>
        <p className="text-[13px] leading-[18px] text-report-ink-2">{f.outcome_reason}</p>
        <p className="flex flex-wrap items-center gap-1.5 text-[12px] leading-4 text-report-ink-3">
          <SimBadge title="Не реальный полёт">симуляция</SimBadge>
          {f.source === 'plan_simulation' ? `Симуляция плана рейса № ${f.plan_id}` : f.source_label}
        </p>
      </header>

      <dl className="grid">
        <Row label="Маршрут">
          {f.origin_name} → {f.destination_name}
        </Row>
        <Row label="Транспорт">{f.vehicle_name}</Row>
        <Row label="Отправление">{formatAtDate(f.departure_at)}</Row>
        <Row label="Завершение, план">{formatAtDate(f.planned_end_at)}</Row>
        <Row label="Завершение, факт">
          {f.ended_at ? formatAtDate(f.ended_at) : f.outcome === 'in_flight' ? 'Рейс ещё не завершён' : NO_DATA}
        </Row>
      </dl>

      <LinkBlock f={f} />

      <Block title={`Заявки рейса: ${cargo.length}`}>
        <ul className="grid gap-2">
          {cargo.map((c) => (
            <CargoCard key={`${c.request_ref}-${c.direction}`} c={c} />
          ))}
        </ul>
      </Block>

      {f.effects.length > 0 ? (
        <Block title="Модельный эффект против автомобиля">
          {f.effects.map((e) => (
            <dl key={e.request_ref} className="grid">
              <Row label="Заявка">{e.request_ref}</Row>
              <Row label="Ожидание детали">
                дрон {formatDuration(e.drone_wait_s)} (факт) · автомобиль {formatDuration(e.car_wait_s)} (модель)
              </Row>
              <Row label="Выигрыш времени">{formatDurationDelta(e.waiting_saved_s)}</Row>
              <Row label="Затраты с простоем">
                дрон {formatRub(e.drone_total_rub)} · автомобиль {formatRub(e.car_total_rub)}
              </Row>
              <Row label="Экономия">{e.total_saving_rub == null ? NO_DATA : formatRub(e.total_saving_rub, { signed: true })}</Row>
              {e.missing.length > 0 ? <Row label="Не хватает">{e.missing.join('; ')}</Row> : null}
            </dl>
          ))}
          <p className="text-[11.5px] leading-4 text-report-ink-3">Модельная оценка, не измерение.</p>
        </Block>
      ) : null}

      <Block title={`История событий: ${f.events.length}`}>
        {f.events.length === 0 ? (
          <p className="text-[13px] text-report-ink-3">{NO_DATA}</p>
        ) : (
          <ol className="grid">
            {f.events.map((e) => (
              <li
                key={e.seq}
                className={cn(
                  'grid grid-cols-[48px_minmax(0,1fr)] gap-2 border-b border-report-sep py-1.5 text-[12.5px] leading-[17px] last:border-b-0',
                  isNotableEvent(e) ? 'text-report-ink' : 'text-report-ink-2',
                )}
              >
                <time dateTime={e.at} className="text-report-ink-3 tabular-nums">
                  {formatAtDay(e.at).split(', ')[1]}
                </time>
                <span className={cn(e.type === 'link_lost' || e.type === 'flight_aborted' ? 'font-semibold text-report-fail' : '', e.type === 'link_restored' && 'font-semibold')}>
                  {e.message}
                  {e.position ? (
                    <span className="block text-report-ink-3">
                      последнее известное положение: {formatCoords(e.position[1], e.position[0])}
                    </span>
                  ) : null}
                  {e.late ? <span className="block text-report-late">получено с опозданием — после восстановления связи</span> : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Block>
    </div>
  )
}

function LinkBlock({ f }: { f: FlightDetail }) {
  const { link } = f
  if (link.state === 'lost') {
    return (
      <div role="status" className="border border-report-fail bg-report-fail-bg px-3 py-2 text-[13px] leading-[18px] text-report-fail">
        <b className="font-semibold">Связь потеряна.</b> Последнее известное положение:{' '}
        {link.last_position ? formatCoords(link.last_position[1], link.last_position[0]) : NO_DATA}; последнее обновление:{' '}
        {link.last_update_at ? formatAtDate(link.last_update_at) : NO_DATA}. События после потери ещё не получены.
      </div>
    )
  }
  if (link.lost_count > 0) {
    return (
      <p className="report-paper border border-report-line bg-report-card px-3 py-2 text-[13px] leading-[18px] text-report-ink-2">
        Связь терялась ({link.lost_count}) и восстановилась; отложенные события отмечены в истории. На итог рейса это не влияет.
      </p>
    )
  }
  return null
}

function CargoCard({ c }: { c: FlightCargo }) {
  const ok = c.outcome === 'delivered_on_time'
  const bad = c.outcome === 'not_delivered' || c.outcome === 'partial'
  return (
    <li className="report-paper border border-report-line bg-report-card px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[13.5px] font-semibold">
          {c.direction === 'forward' ? 'Туда' : 'Обратно'} · {c.name}
        </span>
        <span
          className={cn(
            'text-[12.5px] font-semibold',
            ok ? 'text-report-ok' : bad ? 'text-report-fail' : c.outcome === 'delivered_late' ? 'text-report-late' : 'text-report-flight',
          )}
        >
          {CARGO_OUTCOME_TEXT[c.outcome]}
        </span>
      </div>
      <dl className="mt-1 grid">
        <Row label="Заявка">
          {c.request_ref} · {PRIORITY_TEXT[c.priority]}
          {c.recipient_unit ? ` · получатель: ${c.recipient_unit}` : ''}
        </Row>
        <Row label="Груз в рейсе">
          {formatMass(c.weight_planned_kg)}
          {c.units_planned < c.order_units ? ` · часть заявки на ${formatMass(c.order_weight_kg)}` : ''}
        </Row>
        <Row label="Передано">
          {c.units_delivered >= c.units_planned ? 'Весь груз рейса' : c.units_delivered > 0 ? 'Частично' : 'Не передан'}
        </Row>
        <Row label="Срок заявки">{formatAtDate(c.deadline_at)}</Row>
        <Row label="Доставка, план">{formatAtDate(c.planned_delivery_at)}</Row>
        <Row label="Доставка, факт">
          {c.delivered_at ? formatAtDate(c.delivered_at) : NO_DATA}
          {c.late_s != null && c.late_s > 0 ? <span className="text-report-late"> · опоздание {formatDuration(c.late_s)}</span> : null}
        </Row>
      </dl>
    </li>
  )
}
