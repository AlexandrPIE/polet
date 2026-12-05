/**
 * Раздел «Аналитика полётов» (`/analytics`, ARCHITECTURE §16, DESIGN §3.6): светлый лист отчёта по центру.
 *
 * Сверху вниз: период и часы сценария · сводные показатели · диаграмма «Какие заказы доставил дрон» и модельный
 * эффект срочных доставок · история рейсов с фильтром по статусу и поиском. Все блоки — из одного ответа
 * `GET /api/analytics`, поэтому период у них один. Фильтр и поиск хранятся в адресе (`?status=&q=`) и
 * сохраняются при переходе к рейсу и обратно. Выбор рейса → `/analytics/flights/:id` (маршрут на карте).
 */
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { Slot } from '@/app/shell'
import { cn } from '@/shared/lib/cn'
import { useEscapeClose } from '@/shared/lib/useEscapeClose'
import {
  formatAtDate,
  formatAtDay,
  formatDuration,
  formatDurationDelta,
  formatIsoDate,
  formatMass,
  formatNumber,
  formatPercent,
  formatRub,
  NO_DATA,
  plural,
} from '@/shared/lib/format'
import { Skeleton } from '@/shared/ui'
import {
  DEFAULT_DAYS,
  useAnalyticsReport,
  type AnalyticsPeriod,
  type AnalyticsReport,
  type EmergencyEffect,
  type FlightCargo,
  type FlightOutcome,
  type FlightRow,
  type OutcomeCount,
  type PeriodQuery,
} from './api'
import {
  countByOutcome,
  datesProblem,
  FILTER_PARAM,
  filterFlights,
  OUTCOME_GLYPH,
  OUTCOME_ORDER,
  OUTCOME_TEXT,
  outcomeFilterFrom,
  PERIOD_PRESETS,
  periodFromSearch,
  periodToSearch,
  type OutcomeFilter,
} from './display'
import { KpiTile, OutcomeBadge, SectionHeading, SimBadge } from './parts'

export function AnalyticsRoute() {
  const navigate = useNavigate()
  const location = useLocation()
  const [search, setSearch] = useSearchParams()
  const close = () => (location.key !== 'default' ? navigate(-1) : navigate('/'))
  useEscapeClose(close)
  const period = periodFromSearch(search)
  const report = useAnalyticsReport(period)
  const setPeriod = (next: PeriodQuery) => setSearch(periodToSearch(next, search), { replace: true })

  return (
    <>
      <Slot name="topbarCenter">
        <span>Аналитика полётов</span>
      </Slot>
      <Slot name="center">
        <section
          aria-labelledby="analytics-title"
          data-density="regular"
          className="glass report-glass flex w-[1220px] max-w-full flex-col overflow-clip text-report-ink"
        >
          <header className="flex items-start justify-between gap-4 border-b border-report-sep px-6 pt-4 pb-3">
            <div className="min-w-0">
              <p className="text-[12px] leading-4 font-semibold tracking-[0.04em] text-report-ink-3 uppercase">
                Чаяндинское НГКМ · только рейсы дронов
              </p>
              <h1 id="analytics-title" className="mt-0.5 text-[22px] leading-7 font-semibold text-report-ink">
                Аналитика полётов
              </h1>
              {report.data ? (
                <>
                  <PeriodLine period={report.data.period} updating={report.isPlaceholderData} />
                  <PeriodControls key={`${periodKey(period)}|${report.data.period.from_date}|${report.data.period.to_date}`} query={period} period={report.data.period} onChange={setPeriod} />
                </>
              ) : null}
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Закрыть аналитику"
              className="grid size-9 shrink-0 place-items-center text-report-ink-2 hover:bg-report-hover hover:text-report-ink focus-visible:outline-2 focus-visible:outline-report-accent"
            >
              <X aria-hidden className="size-5" />
            </button>
          </header>
          <div className="relative min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6">
            {report.isPending ? (
              <ReportSkeleton />
            ) : report.isError ? (
              <div role="alert" className="border border-report-fail bg-report-fail-bg px-4 py-3 text-[14px] text-report-fail">
                {report.error instanceof Error ? report.error.message : 'Не удалось загрузить аналитику'}
                <button type="button" onClick={() => report.refetch()} className="ml-3 font-semibold underline">
                  Повторить
                </button>
                {'from' in period ? (
                  <button type="button" onClick={() => setPeriod({ days: DEFAULT_DAYS })} className="ml-3 font-semibold underline">
                    Последние {DEFAULT_DAYS} суток
                  </button>
                ) : null}
              </div>
            ) : (
              <ReportBody report={report.data} />
            )}
          </div>
        </section>
      </Slot>
    </>
  )
}

function periodKey(q: PeriodQuery): string {
  return 'from' in q ? `${q.from}..${q.to}` : `d${q.days}`
}

function PeriodLine({ period, updating }: { period: AnalyticsPeriod; updating: boolean }) {
  const length =
    period.kind === 'last_days'
      ? `последние ${period.days} ${plural(period.days, ['сутки', 'суток', 'суток'])}`
      : `${period.days} ${plural(period.days, ['день', 'дня', 'дней'])}`
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-[18px] text-report-ink-2">
      <span>
        Период: <b className="font-semibold text-report-ink">{formatAtDate(period.from_at)}</b> —{' '}
        <b className="font-semibold text-report-ink">{formatAtDate(period.to_at)}</b> (UTC+9), {length}, по дате отправления
      </span>
      <span className="inline-flex items-center gap-1.5 border border-report-accent-line bg-report-accent-soft px-2 py-0.5 text-[12px] leading-4 text-report-accent">
        Часы сценария: {formatAtDate(period.clock.now_at)}
      </span>
      {updating ? (
        <span role="status" className="text-[12px] text-report-ink-3">
          Обновляется…
        </span>
      ) : null}
    </div>
  )
}

/**
 * Выбор периода: последние 7 или 30 суток, весь архив или свои даты «с … по …» (местное время, UTC+9).
 * Свои даты применяются кнопкой «Показать», после проверки, что начало не позже конца и часов сценария.
 */
function PeriodControls({
  query,
  period,
  onChange,
}: {
  query: PeriodQuery
  period: AnalyticsPeriod
  onChange: (next: PeriodQuery) => void
}) {
  const clockDate = period.clock.now_at.slice(0, 10)
  const allFrom = period.earliest_date
  const isAll = 'from' in query && allFrom != null && query.from === allFrom && query.to === clockDate
  const isDates = 'from' in query && !isAll
  const [editing, setEditing] = useState(isDates)
  const [from, setFrom] = useState(period.from_date)
  const [to, setTo] = useState(period.to_date)
  const problem = datesProblem(from, to, clockDate)

  type Option = { key: string; label: string; active: boolean; pick: () => void }
  const options: Option[] = [
    ...PERIOD_PRESETS.map((d) => ({
      key: `d${d}`,
      label: `${d} ${plural(d, ['сутки', 'суток', 'суток'])}`,
      active: !editing && 'days' in query && query.days === d,
      pick: () => {
        setEditing(false)
        onChange({ days: d })
      },
    })),
    ...(allFrom
      ? [
          {
            key: 'all',
            label: 'Весь архив',
            active: !editing && isAll,
            pick: () => {
              setEditing(false)
              onChange({ from: allFrom, to: clockDate })
            },
          },
        ]
      : []),
    {
      key: 'dates',
      label: 'Даты…',
      active: editing || isDates,
      pick: () => setEditing(true),
    },
  ]

  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
      <div role="group" aria-label="Период отчёта" className="flex flex-wrap border border-report-line">
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            aria-pressed={o.active}
            onClick={o.pick}
            className={cn(
              'px-3 py-1 text-[13px] leading-[18px] focus-visible:relative focus-visible:outline-2 focus-visible:outline-report-accent',
              o.active ? 'bg-report-accent-soft font-semibold text-report-ink shadow-[inset_0_-2px_0_var(--report-accent)]' : 'text-report-ink-2 hover:bg-report-hover hover:text-report-ink',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-2 text-[13px] leading-[18px] text-report-ink-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!problem) onChange({ from, to })
          }}
        >
          <label className="flex items-center gap-1.5">
            с
            <input
              type="date"
              value={from}
              max={clockDate}
              onChange={(e) => setFrom(e.target.value)}
              aria-label="Дата начала периода"
              className="h-7 border border-report-line bg-transparent px-1.5 text-[13px] text-report-ink tabular-nums focus-visible:outline-2 focus-visible:outline-report-accent"
            />
          </label>
          <label className="flex items-center gap-1.5">
            по
            <input
              type="date"
              value={to}
              max={clockDate}
              onChange={(e) => setTo(e.target.value)}
              aria-label="Дата конца периода"
              className="h-7 border border-report-line bg-transparent px-1.5 text-[13px] text-report-ink tabular-nums focus-visible:outline-2 focus-visible:outline-report-accent"
            />
          </label>
          <button
            type="submit"
            disabled={problem != null}
            className="h-7 bg-report-accent px-3 font-semibold text-gray-900 hover:bg-report-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-report-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            Показать
          </button>
          {problem ? (
            <span role="status" className="text-report-late">
              {problem}
            </span>
          ) : (
            <span className="text-report-ink-3">
              по местному времени (UTC+9){allFrom ? ` · рейсы есть с ${formatIsoDate(allFrom)}` : ''}
            </span>
          )}
        </form>
      ) : null}
    </div>
  )
}

function ReportSkeleton() {
  return (
    <div className="grid gap-4" aria-busy="true" aria-label="Загрузка аналитики">
      <div className="grid grid-cols-3 gap-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[112px]" />
        ))}
      </div>
      <Skeleton className="h-[220px]" />
      <Skeleton className="h-[320px]" />
    </div>
  )
}

export function ReportBody({ report }: { report: AnalyticsReport }) {
  return (
    <div className="grid gap-5">
      <p className="flex flex-wrap items-center gap-2 text-[12.5px] leading-[17px] text-report-ink-2">
        <SimBadge />
        Все рейсы — симуляция, не реальные полёты: демо-архив синтетический, рейсы планов идут по расписанию расчёта.
        {report.later_flights_count > 0
          ? ` Рейсов с отправлением позже часов сценария: ${report.later_flights_count} — в период не входят.`
          : null}
      </p>
      <Summary report={report} />
      <div className="grid gap-5 lg:grid-cols-2">
        <OutcomeChart items={report.outcome_chart} total={report.summary.flights_sent} />
        <CargoChart report={report} />
      </div>
      <Effect effect={report.effect} />
      <FlightsTable rows={report.flights} />
    </div>
  )
}

// ── 1. Сводные показатели ────────────────────────────────────────────────

function shareText(share: number | null | undefined, denominator: number, what: string): string {
  return share == null ? `${NO_DATA}: нет ${what}` : `${formatPercent(share)} из ${formatNumber(denominator)} ${what}`
}

function Summary({ report }: { report: AnalyticsReport }) {
  const s = report.summary
  const none = s.flights_sent === 0
  const count = (n: number) => (none ? NO_DATA : formatNumber(n))
  return (
    <section aria-labelledby="kpi-title" className="grid gap-2.5">
      <SectionHeading id="kpi-title" title="Сводные показатели" aside="Рейсы и заказы считаются отдельно: один рейс может доставить несколько заказов" />
      <dl className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
        <KpiTile
          label="Отправлено рейсов"
          value={count(s.flights_sent)}
          muted={none}
          detail={none ? 'За период рейсов нет' : `завершено ${s.flights_finished}, в пути ${s.flights_in_flight}`}
          hint="Рейсы дронов с отправлением в периоде"
        />
        <KpiTile
          label="Успешные рейсы"
          value={s.flights_finished === 0 ? NO_DATA : formatNumber(s.flights_delivered)}
          muted={s.flights_finished === 0}
          detail={shareText(s.flights_delivered_share, s.flights_finished, 'завершённых')}
          hint={
            s.flights_finished === 0
              ? 'Рейсы «В пути» в долю не входят'
              : `в срок ${s.flights_success} · с опозданием ${s.flights_late} · неуспешных ${s.flights_failed}`
          }
        />
        <KpiTile
          label="Доставленные заказы"
          value={count(s.orders_delivered)}
          muted={none}
          detail="Заявки, груз по которым передан получателю полностью"
          hint="Заказ из нескольких рейсов — один раз"
        />
        <KpiTile
          label="Заказы в срок"
          value={s.orders_delivered === 0 ? NO_DATA : formatNumber(s.orders_on_time)}
          muted={s.orders_delivered === 0}
          detail={shareText(s.orders_on_time_share, s.orders_delivered, 'доставленных')}
          hint="Передача всего груза не позже срока заявки"
        />
        <KpiTile
          label="Возвраты с грузом"
          value={s.returns_finished === 0 ? NO_DATA : formatNumber(s.returns_with_cargo)}
          muted={s.returns_finished === 0}
          detail={shareText(s.returns_with_cargo_share, s.returns_finished, 'завершённых возвратов')}
          hint="Обратный груз передан на базе"
        />
        <KpiTile
          label="Масса доставленного груза"
          value={none ? NO_DATA : formatNumber(s.delivered_weight_kg, { maxFraction: 1 })}
          unit="кг"
          muted={none}
          detail="Туда и обратно, весь переданный груз"
          hint="Сумма по рейсам периода"
        />
      </dl>
    </section>
  )
}

// ── 2. Итоги рейсов: круговая диаграмма ──────────────────────────────────

const OUTCOME_FILL: Record<FlightOutcome, string> = {
  success: 'var(--report-chart-ok)',
  late: 'var(--report-chart-late)',
  failed: 'var(--report-chart-fail)',
  in_flight: 'var(--report-chart-flight)',
}

const DONUT_R = 62
const DONUT_W = 22
const DONUT_C = 2 * Math.PI * DONUT_R
/** Зазор между секторами по окружности, px: секторы не сливаются. */
const DONUT_GAP = 2

/**
 * Рейсы периода по итогам (доли считает backend — от отправленных рейсов). Кольцо: сектор на итог, зазор 2 px;
 * в центре — всего рейсов или наведённый итог. Легенда — знак, слово, число и доля: итог читается без цвета.
 */
function OutcomeChart({ items, total }: { items: OutcomeCount[]; total: number }) {
  const [hover, setHover] = useState<FlightOutcome | null>(null)
  const shown = items.filter((i) => i.flights_count > 0)
  const gap = shown.length > 1 ? DONUT_GAP : 0
  let offset = 0
  const arcs = shown.map((i) => {
    const length = (i.share ?? 0) * DONUT_C
    const arc = { item: i, dash: Math.max(length - gap, 0.5), offset }
    offset += length
    return arc
  })
  const focus = hover ? items.find((i) => i.outcome === hover) : undefined

  return (
    <section aria-labelledby="outcome-title" className="report-paper grid content-start gap-3 border border-report-line bg-report-card px-4 py-3.5">
      <SectionHeading id="outcome-title" title="Итоги рейсов" aside={`Рейсов: ${formatNumber(total)} · доли от отправленных`} />
      {total === 0 ? (
        <p className="py-6 text-center text-[14px] text-report-ink-3">{NO_DATA}: за период рейсов нет</p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <svg
            viewBox="0 0 160 160"
            className="size-[160px] shrink-0"
            role="img"
            aria-label={`Итоги рейсов: ${items.map((i) => `${i.label} ${i.flights_count}`).join(', ')}`}
          >
            <circle cx="80" cy="80" r={DONUT_R} fill="none" stroke="var(--report-track)" strokeWidth={DONUT_W} />
            <g transform="rotate(-90 80 80)">
              {arcs.map(({ item, dash, offset: o }) => (
                <circle
                  key={item.outcome}
                  cx="80"
                  cy="80"
                  r={DONUT_R}
                  fill="none"
                  stroke={OUTCOME_FILL[item.outcome]}
                  strokeWidth={hover === item.outcome ? DONUT_W + 4 : DONUT_W}
                  strokeDasharray={`${dash} ${DONUT_C - dash}`}
                  strokeDashoffset={-o}
                  opacity={hover && hover !== item.outcome ? 0.35 : 1}
                  className="cursor-default transition-[opacity,stroke-width] duration-150"
                  onMouseEnter={() => setHover(item.outcome)}
                  onMouseLeave={() => setHover(null)}
                >
                  <title>{`${item.label}: ${item.flights_count} ${plural(item.flights_count, ['рейс', 'рейса', 'рейсов'])}, ${formatPercent(item.share)}`}</title>
                </circle>
              ))}
            </g>
            <text x="80" y="78" textAnchor="middle" className="fill-report-ink text-[30px] font-semibold tabular-nums">
              {focus ? focus.flights_count : total}
            </text>
            <text x="80" y="98" textAnchor="middle" className="fill-report-ink-3 text-[12px]">
              {focus ? focus.label.toLocaleLowerCase('ru') : plural(total, ['рейс', 'рейса', 'рейсов'])}
            </text>
          </svg>
          <ul className="grid min-w-[220px] flex-1 gap-1" aria-label="Итоги рейсов">
            {items.map((i) => (
              <li
                key={i.outcome}
                onMouseEnter={() => setHover(i.outcome)}
                onMouseLeave={() => setHover(null)}
                className={cn(
                  'grid grid-cols-[12px_18px_minmax(0,1fr)_auto_52px] items-center gap-2 px-1.5 py-1 text-[13.5px] leading-5',
                  hover === i.outcome && 'bg-report-hover',
                  i.flights_count === 0 && 'text-report-ink-3',
                )}
              >
                <span aria-hidden className="size-3" style={{ background: OUTCOME_FILL[i.outcome] }} />
                <span aria-hidden className="text-center text-report-ink-2">
                  {OUTCOME_GLYPH[i.outcome]}
                </span>
                <span className="truncate">{i.label}</span>
                <span className="text-right font-semibold tabular-nums">{i.flights_count}</span>
                <span className="text-right text-report-ink-2 tabular-nums">{formatPercent(i.share)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[11.5px] leading-4 text-report-ink-3">
        «В пути» — рейсы, не завершённые к концу периода. Потеря связи — событие, а не итог.
      </p>
    </section>
  )
}

// ── 3. Диаграмма грузов ──────────────────────────────────────────────────

function CargoChart({ report }: { report: AnalyticsReport }) {
  const items = report.cargo_chart
  const max = Math.max(0, ...items.map((i) => i.orders_count))
  const total = report.summary.orders_delivered
  const [hover, setHover] = useState<string | null>(null)
  return (
    <section aria-labelledby="chart-title" className="report-paper grid content-start gap-3 border border-report-line bg-report-card px-4 py-3.5">
      <SectionHeading id="chart-title" title="Какие заказы доставил дрон" aside={`Заказов: ${formatNumber(total)} · по заявкам, а не по рейсам`} />
      {total === 0 ? (
        <p className="py-6 text-center text-[14px] text-report-ink-3">{NO_DATA}: за период дрон не доставил ни одного заказа</p>
      ) : (
        <ul className="grid gap-2" aria-label="Доставленные заказы по категориям груза">
          {items.map((i) => {
            const pct = max > 0 ? (i.orders_count / max) * 100 : 0
            return (
              <li
                key={i.category}
                className={cn('grid grid-cols-[168px_minmax(0,1fr)] items-center gap-3 px-1 py-0.5', hover === i.category && 'bg-report-hover')}
                onMouseEnter={() => setHover(i.category)}
                onMouseLeave={() => setHover(null)}
                title={`${i.label}: ${i.orders_count} ${plural(i.orders_count, ['заказ', 'заказа', 'заказов'])}`}
              >
                <span className="truncate text-[13.5px] leading-5 text-report-ink">{i.label}</span>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="relative h-5 flex-1 bg-report-track" aria-hidden>
                    {i.orders_count > 0 ? (
                      <span className="absolute inset-y-0 left-0 bg-report-accent" style={{ width: `${pct}%` }} />
                    ) : null}
                  </span>
                  <span className="w-7 shrink-0 text-right text-[14px] leading-5 font-semibold text-report-ink tabular-nums">
                    {i.orders_count}
                  </span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-[11.5px] leading-4 text-report-ink-3">
        Категория — из вида груза заявки; деталь аварийной заявки — «Аварийные детали». Туда и обратно — по своим заявкам.
      </p>
    </section>
  )
}

// ── 5. Экономический эффект ──────────────────────────────────────────────

function Effect({ effect }: { effect: EmergencyEffect }) {
  const has = effect.orders_count > 0
  const saved = effect.waiting_saved_s
  const rub = effect.total_saving_rub
  return (
    <section aria-labelledby="effect-title" className="report-paper grid content-start gap-3 border border-report-line bg-report-card px-4 py-3.5">
      <SectionHeading id="effect-title" title="Модельный эффект срочных доставок" aside={<SimBadge>модельная оценка</SimBadge>} />
      <dl className="grid grid-cols-3 gap-3">
        <EffectFigure label="Аварийных заказов в сравнении" value={`${effect.orders_count} из ${effect.candidates_count}`} />
        <EffectFigure
          label="Ожидание начала ремонта, сумма"
          value={!has || saved == null ? NO_DATA : saved >= 0 ? `−${formatDuration(saved)}` : `+${formatDuration(-saved)}`}
          detail={!has || saved == null ? undefined : saved >= 0 ? 'короче, чем автомобилем' : 'дольше, чем автомобилем'}
        />
        <EffectFigure
          label="Затраты: перевозка + простой"
          value={!has || rub == null ? NO_DATA : `${rub >= 0 ? '−' : '+'}${formatRub(Math.abs(rub))}`}
          detail={!has || rub == null ? undefined : rub >= 0 ? 'дешевле автомобиля' : 'дороже автомобиля'}
        />
      </dl>
      {effect.items.length > 0 ? (
        <table className="w-full text-[12.5px] leading-[17px] tabular-nums">
          <caption className="sr-only">Аварийные заказы: ожидание и затраты дроном и автомобилем</caption>
          <thead className="text-left text-report-ink-3">
            <tr>
              <th scope="col" className="py-1 font-semibold">Заказ</th>
              <th scope="col" className="py-1 text-right font-semibold">Дрон, факт</th>
              <th scope="col" className="py-1 text-right font-semibold">Авто, модель</th>
              <th scope="col" className="py-1 text-right font-semibold">Выигрыш</th>
              <th scope="col" className="py-1 text-right font-semibold">Экономия</th>
            </tr>
          </thead>
          <tbody>
            {effect.items.map((i) => (
              <tr key={i.request_ref} className="border-t border-report-sep">
                <th scope="row" className="py-1 text-left font-medium text-report-ink">{i.request_ref}</th>
                <td className="py-1 text-right">{formatDuration(i.drone_wait_s)}</td>
                <td className="py-1 text-right">{formatDuration(i.car_wait_s)}</td>
                <td className="py-1 text-right">{formatDurationDelta(i.waiting_saved_s)}</td>
                <td className="py-1 text-right">{i.total_saving_rub == null ? NO_DATA : formatRub(i.total_saving_rub, { signed: true })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {effect.missing.length > 0 ? (
        <div className="text-[12.5px] leading-[17px] text-report-ink-2">
          <b className="font-semibold text-report-ink">Не хватает сведений:</b>
          <ul className="mt-0.5 list-disc pl-5">
            {effect.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-[11.5px] leading-4 text-report-ink-3">{effect.note}</p>
    </section>
  )
}

function EffectFigure({ label, value, detail }: { label: string; value: string; detail?: string }) {
  const muted = value === NO_DATA
  return (
    <div className="min-w-0">
      <dt className="text-[12px] leading-4 text-report-ink-3">{label}</dt>
      <dd className={cn('mt-1 tabular-nums', muted ? 'text-[15px] font-semibold text-report-ink-3' : 'text-[20px] leading-6 font-semibold text-report-ink')}>
        {value}
        {detail ? <span className="block text-[12px] leading-4 font-normal text-report-ink-2">{detail}</span> : null}
      </dd>
    </div>
  )
}

// ── 4. История рейсов ────────────────────────────────────────────────────

function cargoCell(items: FlightCargo[], emptyText: string): ReactNode {
  if (items.length === 0) return <span className="text-report-ink-3">{emptyText}</span>
  return (
    <ul className="grid gap-0.5">
      {items.map((c) => (
        <li key={`${c.request_ref}-${c.direction}`} className="min-w-0">
          <span className="text-report-ink">{c.name}</span>
          <span className="whitespace-nowrap text-report-ink-2"> · {formatMass(c.weight_planned_kg)}</span>
          <span className="block text-[11.5px] leading-4 text-report-ink-3">
            заявка {c.request_ref}
            {c.units_planned < c.order_units ? ` · часть заявки на ${formatMass(c.order_weight_kg)}` : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}

function FlightsTable({ rows }: { rows: FlightRow[] }) {
  const [search, setSearch] = useSearchParams()
  const navigate = useNavigate()
  const status = outcomeFilterFrom(search.get(FILTER_PARAM.status))
  const query = search.get(FILTER_PARAM.query) ?? ''
  const [oldestFirst, setOldestFirst] = useState(false)
  const counts = useMemo(() => countByOutcome(rows), [rows])
  const shown = useMemo(() => {
    const list = filterFlights(rows, status, query)
    return oldestFirst ? [...list].reverse() : list
  }, [rows, status, query, oldestFirst])

  const update = (patch: { status?: OutcomeFilter; q?: string }) => {
    const next = new URLSearchParams(search)
    if (patch.status !== undefined) {
      if (patch.status === 'all') next.delete(FILTER_PARAM.status)
      else next.set(FILTER_PARAM.status, patch.status)
    }
    if (patch.q !== undefined) {
      if (patch.q) next.set(FILTER_PARAM.query, patch.q)
      else next.delete(FILTER_PARAM.query)
    }
    setSearch(next, { replace: true })
  }
  const open = (id: string) => navigate({ pathname: `/analytics/flights/${encodeURIComponent(id)}`, search: search.toString() })
  const filtersOn = status !== 'all' || query !== ''

  const options: { value: OutcomeFilter; label: string; n: number }[] = [
    { value: 'all', label: 'Все', n: rows.length },
    ...OUTCOME_ORDER.map((o) => ({ value: o, label: OUTCOME_TEXT[o], n: counts[o] })),
  ]

  return (
    <section aria-labelledby="flights-title" className="grid gap-3">
      <SectionHeading id="flights-title" title="История рейсов" aside={`Показано ${shown.length} из ${rows.length}`} />
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Статус рейса" className="report-paper flex flex-wrap border border-report-line bg-report-card">
          {options.map((o) => {
            const active = status === o.value
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={active}
                onClick={() => update({ status: o.value })}
                className={cn(
                  'px-3 py-1.5 text-[13px] leading-[18px] focus-visible:relative focus-visible:outline-2 focus-visible:outline-report-accent',
                  active ? 'bg-report-accent font-semibold text-gray-900' : 'text-report-ink-2 hover:bg-report-hover hover:text-report-ink',
                )}
              >
                {o.label} <span className={cn('tabular-nums', active ? 'text-gray-900/75' : 'text-report-ink-3')}>{o.n}</span>
              </button>
            )
          })}
        </div>
        <label className="report-paper flex min-w-[280px] flex-1 items-center gap-2 border border-report-line bg-report-card px-2.5 focus-within:outline-2 focus-within:outline-report-accent">
          <Search aria-hidden className="size-4 shrink-0 text-report-ink-3" />
          <span className="sr-only">Поиск по номеру рейса, точке или заявке</span>
          <input
            type="search"
            value={query}
            onChange={(e) => update({ q: e.target.value })}
            name="flight-search"
            autoComplete="off"
            placeholder="Номер рейса, точка или заявка…"
            className="h-8 min-w-0 flex-1 bg-transparent text-[13.5px] text-report-ink outline-none placeholder:text-report-ink-3"
          />
        </label>
      </div>
      <div className="report-paper overflow-x-auto border border-report-line bg-report-card">
        <table className="w-full min-w-[860px] border-collapse text-[13px] leading-[18px] tabular-nums">
          <caption className="sr-only">История рейсов дронов за период</caption>
          <thead>
            <tr className="border-b border-report-line bg-report-track text-left text-[12px] leading-4 text-report-ink-2">
              <th scope="col" aria-sort={oldestFirst ? 'ascending' : 'descending'} className="w-[108px] px-3 py-2 font-semibold">
                <button
                  type="button"
                  onClick={() => setOldestFirst((v) => !v)}
                  className="inline-flex items-center gap-1 hover:text-report-accent focus-visible:outline-2 focus-visible:outline-report-accent"
                  aria-label={oldestFirst ? 'Отправление: сначала старые. Показать новые сверху' : 'Отправление: новые сверху. Показать старые сверху'}
                >
                  Отправление
                  {oldestFirst ? <ArrowUpNarrowWide aria-hidden className="size-3.5" /> : <ArrowDownWideNarrow aria-hidden className="size-3.5" />}
                </button>
              </th>
              <th scope="col" className="w-[84px] px-3 py-2 font-semibold">Рейс</th>
              <th scope="col" className="px-3 py-2 font-semibold">Маршрут</th>
              <th scope="col" className="px-3 py-2 font-semibold">Груз туда</th>
              <th scope="col" className="px-3 py-2 font-semibold">Обратный груз</th>
              <th scope="col" className="w-[136px] px-3 py-2 font-semibold">Статус</th>
              <th scope="col" className="w-[104px] px-3 py-2 font-semibold">Доставка, факт</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr
                key={r.id}
                onClick={() => open(r.id)}
                className="cursor-pointer border-b border-report-sep align-top last:border-b-0 hover:bg-report-hover"
              >
                <td className="px-3 py-2 whitespace-nowrap text-report-ink">{formatAtDay(r.departure_at)}</td>
                <th scope="row" className="px-3 py-2 text-left font-semibold">
                  <Link
                    to={{ pathname: `/analytics/flights/${encodeURIComponent(r.id)}`, search: search.toString() }}
                    onClick={(e) => e.stopPropagation()}
                    className="text-report-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-report-accent"
                    aria-label={`Рейс ${r.code}: подробности`}
                  >
                    {r.code}
                  </Link>
                  <span className="block text-[11px] leading-4 font-normal whitespace-nowrap text-report-ink-3">
                    {r.source === 'plan_simulation' ? `план № ${r.plan_id}` : 'демо-архив'}
                  </span>
                </th>
                <td className="px-3 py-2 text-report-ink">
                  {r.origin_name}
                  <span aria-hidden className="text-report-ink-3"> → </span>
                  <span className="sr-only"> — </span>
                  {r.destination_name}
                </td>
                <td className="px-3 py-2">{cargoCell(r.forward, NO_DATA)}</td>
                <td className="px-3 py-2">{cargoCell(r.return_cargo, 'Не планировался')}</td>
                <td className="px-3 py-2">
                  <OutcomeBadge outcome={r.outcome} />
                  {r.link.state === 'lost' ? (
                    <span className="mt-1 block text-[11.5px] leading-4 text-report-fail">Связь потеряна</span>
                  ) : r.link.lost_count > 0 ? (
                    <span className="mt-1 block text-[11.5px] leading-4 text-report-ink-3">связь терялась и восстановилась</span>
                  ) : null}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {r.delivered_at ? formatAtDay(r.delivered_at) : <span className="text-report-ink-3">{NO_DATA}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? (
          <div className="grid justify-items-center gap-2 px-4 py-8 text-center">
            <p className="text-[14px] font-semibold text-report-ink">
              {rows.length === 0 ? 'За период нет рейсов дронов' : 'Нет рейсов, подходящих под фильтр'}
            </p>
            <p className="text-[13px] text-report-ink-2">
              {rows.length === 0
                ? 'Рейс появится здесь, когда будет запущена симуляция подтверждённого плана дроном.'
                : 'Измените статус или текст поиска.'}
            </p>
            {filtersOn ? (
              <button
                type="button"
                onClick={() => update({ status: 'all', q: '' })}
                className="mt-1 border border-report-accent-line px-3 py-1 text-[13px] font-semibold text-report-accent hover:bg-report-accent-soft"
              >
                Сбросить фильтр
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  )
}
