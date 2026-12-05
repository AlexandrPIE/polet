/**
 * Нижний лист «Детали расчёта» (DESIGN §3.1): вкладки «Сравнение» (таблица SPEC §5.3), «Расписание»
 * (лента), «Риски и ограничения», «Допущения и источники». Всё — из `CalculationResult` свойством.
 *
 * Лист управляемый по желанию: `tab`/`onTabChange` и `open`/`onOpenChange` можно не передавать.
 * План рейса передаёт свои строки ленты (`scheduleRows`, оба варианта) и старт (`startAt`).
 */
import { useState, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import {
  formatClockAt,
  formatDateTime,
  formatDistance,
  formatDuration,
  formatMass,
  formatMinutes,
  formatNumber,
  formatPercent,
  formatRub,
  formatRubPerMin,
  formatSpeed,
  formatTariff,
  formatTemperature,
  formatUnits,
  formatVisibility,
  formatWind,
  formatKm,
  NO_DATA,
} from '@/shared/lib/format'
import {
  BottomSheet,
  Chip,
  DataTable,
  ModeIcon,
  MODE_NAME,
  StatusChip,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type ChipTone,
  type Column,
  type Mode,
} from '@/shared/ui'
import {
  CONNECTIVITY_LABEL,
  countIssues,
  durationWords,
  hasWait,
  isLate,
  latenessText,
  MODES,
  PRECIPITATION_LABEL,
  SEVERITY_LABEL,
  WEATHER_PRESET_LABEL,
  type CalculationResult,
  type Finding,
  type ProvenanceMap,
  type Source,
  type Vehicle,
  type VehicleResult,
} from './labels'
import { Prov, provAt } from './Prov'
import { ScheduleTimeline, scheduleRowsFromResult, type ScheduleRow } from './ScheduleTimeline'

export type DetailsTab = 'compare' | 'schedule' | 'risks' | 'assumptions'

export interface DetailsSheetProps {
  result: CalculationResult | null
  selectedMode: Mode
  tab?: DetailsTab
  onTabChange?: (tab: DetailsTab) => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Старт плана (ISO +09:00): моменты — время часов. Нет — минуты от момента расчёта. */
  startAt?: string | null
  /** Свои строки ленты расписания (план: оба варианта). По умолчанию — три вида транспорта. */
  scheduleRows?: readonly ScheduleRow[]
  selectedScheduleKey?: string | null
  sources?: readonly Source[] | null
  /** Идёт пересчёт: содержимое приглушено. */
  pending?: boolean
  /** Текст вместо содержимого, когда результата нет. */
  emptyText?: string
}

export function DetailsSheet({
  result,
  selectedMode,
  tab: tabProp,
  onTabChange,
  open: openProp,
  onOpenChange,
  startAt,
  scheduleRows,
  selectedScheduleKey,
  sources,
  pending,
  emptyText = 'Появится после расчёта.',
}: DetailsSheetProps) {
  const [tabState, setTabState] = useState<DetailsTab>('compare')
  const [openState, setOpenState] = useState(false)
  const tab = tabProp ?? tabState
  const open = openProp ?? openState
  const setTab = (t: DetailsTab) => (onTabChange ? onTabChange(t) : setTabState(t))
  const setOpen = (o: boolean) => (onOpenChange ? onOpenChange(o) : setOpenState(o))
  const issues = result ? countIssues(result.vehicles[selectedMode]) : 0

  const tabs: { value: DetailsTab; label: string }[] = [
    { value: 'compare', label: 'Сравнение' },
    { value: 'schedule', label: 'Расписание' },
    { value: 'risks', label: issues > 0 ? `Риски · ${issues}` : 'Риски' },
    { value: 'assumptions', label: 'Допущения' },
  ]

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        setTab(v as DetailsTab)
        setOpen(true)
      }}
    >
      <BottomSheet
        title="Детали расчёта"
        open={open}
        onOpenChange={setOpen}
        bar={
          <TabsList aria-label="Детали расчёта">
            {tabs.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        }
      >
        <div className={cn('transition-opacity duration-(--dur-fast)', pending && 'opacity-60')} aria-busy={pending || undefined}>
          {!result ? (
            tabs.map((t) => (
              <TabsContent key={t.value} value={t.value}>
                <p className="type-secondary text-ink-3">{emptyText}</p>
              </TabsContent>
            ))
          ) : (
            <>
              <TabsContent value="compare">
                <CompareTable result={result} selectedMode={selectedMode} startAt={startAt} />
              </TabsContent>
              <TabsContent value="schedule">
                <ScheduleTimeline
                  rows={scheduleRows ?? scheduleRowsFromResult(result)}
                  deadlineS={result.resolved.forward.deadline_s}
                  startAt={startAt}
                  selectedKey={selectedScheduleKey ?? selectedMode}
                />
              </TabsContent>
              <TabsContent value="risks">
                <RisksPanel result={result} selectedMode={selectedMode} />
              </TabsContent>
              <TabsContent value="assumptions">
                <AssumptionsPanel result={result} sources={sources} />
              </TabsContent>
            </>
          )}
        </div>
      </BottomSheet>
    </Tabs>
  )
}

// ── Сравнение ────────────────────────────────────────────────────────────

interface MetricRow {
  key: string
  label: string
  cell: (vr: VehicleResult) => ReactNode
}

export function CompareTable({ result, selectedMode, startAt }: { result: CalculationResult; selectedMode: Mode; startAt?: string | null }) {
  const at = (s: number | null | undefined) => (startAt ? formatClockAt(startAt, s) : formatDuration(s))
  const hasReturn = result.resolved.return_cargo !== null
  const rows: MetricRow[] = [
    { key: 'status', label: 'Проверка модели', cell: (vr) => <StatusChip status={vr.status} short /> },
    { key: 'cycles', label: 'Полных циклов', cell: (vr) => (vr.cycles_count === null ? null : formatNumber(vr.cycles_count)) },
    { key: 'first', label: 'Первая часть прямого груза', cell: (vr) => at(vr.first_forward_delivery_s) },
    { key: 'last', label: 'Последняя часть прямого груза', cell: (vr) => at(vr.last_forward_delivery_s) },
    {
      key: 'deadline',
      label: 'Срок прямого груза',
      cell: (vr) => (vr.deadline_met === null ? null : vr.deadline_met ? 'в срок' : isLate(vr.forward_late_s) ? latenessText(vr.forward_late_s) : 'опоздание'),
    },
    ...(hasReturn
      ? [
          { key: 'return_wait', label: 'Ожидание обратного груза', cell: (vr: VehicleResult) => (vr.return_wait_s === null ? null : hasWait(vr.return_wait_s) ? durationWords(vr.return_wait_s) : 'нет') },
          { key: 'return_done', label: 'Обратный груз передан', cell: (vr: VehicleResult) => at(vr.return_delivered_s) },
        ]
      : []),
    { key: 'returned', label: 'Возврат на базу', cell: (vr) => at(vr.returned_to_base_s) },
    { key: 'completed', label: 'Полное выполнение', cell: (vr) => at(vr.completed_s) },
    { key: 'cost', label: 'Стоимость перевозки', cell: (vr) => formatRub(vr.cost_total_rub) },
    { key: 'per_unit', label: 'На единицу прямого груза', cell: (vr) => formatRub(vr.cost_per_unit_rub) },
    { key: 'load_fwd', label: 'Загрузка туда', cell: (vr) => formatPercent(vr.load_factor_forward) },
    { key: 'load_ret', label: 'Загрузка обратно', cell: (vr) => (hasReturn ? formatPercent(vr.load_factor_return) : 'порожний') },
    {
      key: 'downtime',
      label: 'Простой',
      cell: (vr) =>
        vr.downtime === null
          ? null
          : !vr.downtime.applies
            ? 'простоя нет'
            : `${formatMinutes(vr.downtime.duration_min)} × ${vr.downtime.rate_rub_per_min === null ? 'ставка неизвестна' : formatRubPerMin(vr.downtime.rate_rub_per_min)}`,
    },
    { key: 'loss', label: 'Потери от простоя', cell: (vr) => (vr.downtime === null ? null : formatRub(vr.downtime.loss_rub)) },
    { key: 'total', label: 'Итого с простоем', cell: (vr) => formatRub(vr.total_with_downtime_rub) },
    { key: 'distance', label: 'Плечо в одну сторону', cell: (vr) => formatDistance(vr.route_distance_m) },
    { key: 'speed', label: 'Скорость с учётом погоды', cell: (vr) => formatSpeed(vr.effective_speed_kmh) },
  ]
  const columns: Column<MetricRow>[] = [
    { key: 'label', header: 'Показатель', cell: (r) => r.label, rowHeader: true, width: '30%' },
    ...MODES.map(
      (m): Column<MetricRow> => ({
        key: m,
        header: (
          <span className={cn('inline-flex items-center gap-1.5', m === selectedMode && 'text-blue')}>
            <ModeIcon mode={m} size={14} />
            {MODE_NAME[m]}
          </span>
        ),
        cell: (r) => r.cell(result.vehicles[m]),
        align: 'right',
      }),
    ),
  ]
  return (
    <DataTable
      caption="Сравнение доставки по видам транспорта"
      columns={columns}
      rows={rows}
      getRowKey={(r) => r.key}
      isRowSelected={(r) => r.key === 'total'}
      dense
    />
  )
}

// ── Риски ────────────────────────────────────────────────────────────────

const SEVERITY_ORDER: Finding['severity'][] = ['fail', 'insufficient', 'risk', 'info']
const SEVERITY_TONE: Record<Finding['severity'], ChipTone> = { fail: 'fail', insufficient: 'nodata', risk: 'risk', info: 'nodata' }

export function RisksPanel({ result, selectedMode }: { result: CalculationResult; selectedMode: Mode }) {
  const ordered = [selectedMode, ...MODES.filter((m) => m !== selectedMode)]
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {ordered.map((m) => {
        const vr = result.vehicles[m]
        return (
          <section key={m} aria-label={MODE_NAME[m]} className="grid content-start gap-2">
            <h3 className="flex items-center gap-2 type-section text-ink">
              <ModeIcon mode={m} size={16} />
              {MODE_NAME[m]}
              <StatusChip status={vr.status} short />
            </h3>
            {vr.findings.length === 0 ? <p className="type-secondary text-ink-3">Ограничений и рисков нет</p> : null}
            {SEVERITY_ORDER.map((sev) => {
              const items = vr.findings.filter((f) => f.severity === sev)
              if (items.length === 0) return null
              return (
                <div key={sev} className="grid gap-1">
                  <Chip tone={SEVERITY_TONE[sev]} icon={sev !== 'info'}>
                    {SEVERITY_LABEL[sev]}
                  </Chip>
                  <ul className="grid gap-1 pl-1">
                    {items.map((f, i) => (
                      <li key={`${f.code}-${i}`} className="type-secondary text-ink-2">
                        {f.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}

// ── Допущения и источники ───────────────────────────────────────────────

function Line({ label, value, prov }: { label: string; value: ReactNode; prov?: ReactNode }) {
  const missing = value === null || value === undefined || value === NO_DATA
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-sep py-1 text-[13px] leading-[18px] last:border-b-0">
      <dt className="text-ink-2">{label}</dt>
      <dd className={cn('flex items-center gap-1.5 text-right tabular-nums', missing ? 'text-ink-3' : 'font-[550] text-ink')}>
        {missing ? NO_DATA : value}
        {prov}
      </dd>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid content-start gap-1">
      <h3 className="type-section text-ink">{title}</h3>
      <dl>{children}</dl>
    </section>
  )
}

/** Параметр к виду транспорта не относится (поле `null` у автомобиля и вертолёта). */
const NA = 'не применяется'

const TRI_TEXT = { yes: 'да', no: 'нет', unknown: 'неизвестно' } as const

/** «×0,9» */
function factor(v: number): string {
  return `×${formatNumber(v, { maxFraction: 2, minFraction: 1 })}`
}

export function AssumptionsPanel({ result, sources }: { result: CalculationResult; sources?: readonly Source[] | null }) {
  const r = result.resolved
  const map: ProvenanceMap = r.provenance_map
  const p = (path: string) => <Prov value={provAt(map, path)} sources={sources} fallback={null} />
  const w = r.scenario.weather
  const infra = r.scenario.infrastructure
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-3">
        <Group title="Входные данные">
          <Line label="Маршрут" value={`${r.origin.name} → ${r.destination.name}`} prov={<Prov value={r.destination.provenance} sources={sources} />} />
          <Line
            label="Прямой груз"
            value={`${r.forward.name} · ${formatMass(r.forward.weight_kg)} · ${formatUnits(r.forward.units)}${r.forward.divisible ? ' · делимый' : ' · неделимый'}`}
            prov={p('forward.weight_kg')}
          />
          <Line label="Готов к отправке" value={r.forward.ready_s > 0 ? `через ${formatDuration(r.forward.ready_s)}` : 'сразу'} prov={p('forward.ready_s')} />
          <Line label="Срок" value={r.forward.deadline_s === null ? null : formatDuration(r.forward.deadline_s)} prov={p('forward.deadline_s')} />
          <Line
            label="Обратный груз"
            value={
              r.return_cargo
                ? `${r.return_cargo.name} · ${formatMass(r.return_cargo.weight_kg)} · мест ${formatNumber(r.return_cargo.units)} · готов через ${formatDuration(r.return_cargo.ready_s)}`
                : 'нет'
            }
            prov={r.return_cargo ? p('return_cargo.weight_kg') : null}
          />
          <Line
            label="Простой"
            value={!r.downtime_applies ? 'нет' : r.downtime_rate_rub_per_min === null ? 'ставка неизвестна' : formatRubPerMin(r.downtime_rate_rub_per_min)}
            prov={p('downtime_rate_rub_per_min')}
          />
        </Group>
        <Group title="Погода">
          <Line label="Сценарий" value={WEATHER_PRESET_LABEL[w.preset]} prov={p('weather.preset')} />
          <Line label="Температура" value={formatTemperature(w.temperature_c)} prov={p('weather.temperature_c')} />
          <Line label="Ветер" value={formatWind(w.wind_ms)} prov={p('weather.wind_ms')} />
          <Line label="Осадки" value={PRECIPITATION_LABEL[w.precipitation]} prov={p('weather.precipitation')} />
          <Line label="Видимость" value={formatVisibility(w.visibility_m)} prov={p('weather.visibility_m')} />
          <Line label="Скорость дрона" value={factor(w.factors.drone_speed)} prov={p('weather.factors.drone_speed')} />
          <Line label="Дальность дрона" value={factor(w.factors.drone_range)} prov={p('weather.factors.drone_range')} />
          <Line label="Скорость автомобиля" value={factor(w.factors.car_speed)} prov={p('weather.factors.car_speed')} />
          <Line label="Скорость вертолёта" value={factor(w.factors.helicopter_speed)} prov={p('weather.factors.helicopter_speed')} />
        </Group>
        <Group title="Инфраструктура">
          <Line label="Площадка в пункте А" value={TRI_TEXT[infra.pad_origin]} prov={p('infrastructure.pad_origin')} />
          <Line label="Площадка в пункте Б" value={TRI_TEXT[infra.pad_destination]} prov={p('infrastructure.pad_destination')} />
          <Line label="Зарядка в пункте А" value={TRI_TEXT[infra.charging_base]} prov={p('infrastructure.charging_base')} />
          <Line label="Зарядка в пункте Б" value={TRI_TEXT[infra.charging_site]} prov={p('infrastructure.charging_site')} />
          <Line label="Связь на маршруте" value={CONNECTIVITY_LABEL[infra.connectivity].toLowerCase()} prov={p('infrastructure.connectivity')} />
          <Line label="Воздушное плечо" value={formatDistance(r.air_route.distance_m)} prov={<Prov value={r.air_route.provenance} sources={sources} />} />
          <Line
            label="Дорожное плечо"
            value={r.road_route.status === 'ok' ? formatDistance(r.road_route.distance_m) : 'маршрут не найден'}
            prov={<Prov value={r.road_route.provenance} sources={sources} />}
          />
        </Group>
      </div>

      <VehiclesTable vehicles={r.vehicles} map={map} sources={sources} />

      <section className="grid gap-1.5">
        <h3 className="type-section text-ink">Допущения модели</h3>
        <ul className="grid list-disc gap-1 pl-5 type-secondary text-ink-2">
          {result.assumptions.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
        <p className="type-hint">
          Формула {result.formula_version} · рассчитано {formatDateTime(result.calculated_at)}. Расчёт по модели, не допуск к полёту.
        </p>
      </section>
    </div>
  )
}

interface ParamRow {
  key: string
  label: string
  value: (v: Vehicle) => string | null
  path?: string
}

const PARAMS: ParamRow[] = [
  { key: 'name', label: 'Транспорт', value: (v) => v.name },
  { key: 'payload', label: 'Грузоподъёмность', value: (v) => formatMass(v.payload_kg), path: 'payload_kg' },
  { key: 'speed', label: 'Средняя скорость', value: (v) => formatSpeed(v.speed_kmh), path: 'speed_kmh' },
  { key: 'range', label: 'Дальность на одном заряде', value: (v) => (v.range_km === null ? NA : formatKm(v.range_km)), path: 'range_km' },
  { key: 'reserve', label: 'Используемая доля дальности', value: (v) => (v.reserve_factor === null ? NA : formatPercent(v.reserve_factor)), path: 'reserve_factor' },
  { key: 'prep', label: 'Подготовка', value: (v) => formatMinutes(v.prep_min), path: 'prep_min' },
  { key: 'unload', label: 'Передача на площадке', value: (v) => formatMinutes(v.unload_min), path: 'unload_min' },
  { key: 'load', label: 'Погрузка обратного груза', value: (v) => formatMinutes(v.load_min), path: 'load_min' },
  { key: 'handover', label: 'Передача на базе', value: (v) => formatMinutes(v.handover_min), path: 'handover_min' },
  { key: 'service', label: 'Обслуживание после цикла', value: (v) => formatMinutes(v.service_min), path: 'service_min' },
  { key: 'charge', label: 'Зарядка на площадке', value: (v) => (v.site_charge_min === null ? NA : formatMinutes(v.site_charge_min)), path: 'site_charge_min' },
  { key: 'fixed', label: 'Выезд / вылет', value: (v) => formatRub(v.tariffs.fixed_rub), path: 'tariffs.fixed_rub' },
  { key: 'per_km', label: 'Тариф за км', value: (v) => formatTariff(v.tariffs.per_km_rub, 'км'), path: 'tariffs.per_km_rub' },
  { key: 'per_hour', label: 'Тариф за час', value: (v) => formatTariff(v.tariffs.per_hour_rub, 'ч'), path: 'tariffs.per_hour_rub' },
  {
    key: 'wind',
    label: 'Предел ветра',
    value: (v) => (v.weather_limits === null ? NA : v.weather_limits.wind_max_ms === null ? 'не задан' : formatWind(v.weather_limits.wind_max_ms)),
  },
  {
    key: 'temp',
    label: 'Минимальная температура',
    value: (v) => (v.weather_limits === null ? NA : v.weather_limits.temp_min_c === null ? 'не задана' : formatTemperature(v.weather_limits.temp_min_c)),
  },
  {
    key: 'vis',
    label: 'Минимальная видимость',
    value: (v) =>
      v.weather_limits === null ? NA : v.weather_limits.visibility_min_m === null ? 'не задана' : formatVisibility(v.weather_limits.visibility_min_m),
  },
  {
    key: 'precip',
    label: 'Допустимые осадки',
    value: (v) =>
      v.weather_limits === null
        ? NA
        : v.weather_limits.precipitation_max === null
          ? 'не задано'
          : `до: ${PRECIPITATION_LABEL[v.weather_limits.precipitation_max].replace(' осадки', '')}`,
  },
]

function VehiclesTable({ vehicles, map, sources }: { vehicles: CalculationResult['resolved']['vehicles']; map: ProvenanceMap; sources?: readonly Source[] | null }) {
  const columns: Column<ParamRow>[] = [
    { key: 'label', header: 'Параметр транспорта', cell: (r) => r.label, rowHeader: true, width: '28%' },
    ...MODES.map(
      (m): Column<ParamRow> => ({
        key: m,
        header: MODE_NAME[m],
        align: 'right',
        cell: (r) => {
          const v = vehicles[m]
          const text = r.value(v)
          const prov = r.path ? provAt(map, `vehicles.${m}.${r.path}`) : null
          return (
            <span className="inline-flex items-center justify-end gap-1.5">
              {text ?? NO_DATA}
              {prov && prov.kind === 'user_input' ? <Prov value={prov} sources={sources} /> : null}
            </span>
          )
        },
      }),
    ),
  ]
  return (
    <section className="grid gap-1.5">
      <div className="flex items-center gap-2">
        <h3 className="type-section text-ink">Параметры транспорта и тарифы</h3>
        <Prov value={provAt(map, 'vehicles.drone.speed_kmh')} sources={sources} />
        <span className="type-hint">«ввод» — изменено пользователем</span>
      </div>
      <DataTable caption="Параметры транспорта" columns={columns} rows={PARAMS} getRowKey={(r) => r.key} dense />
    </section>
  )
}
