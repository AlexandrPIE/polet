/**
 * Таблица сравнения (DESIGN §3.3): строки — параметры и итоги, столбцы — «Базовый», «Разница», «Осторожный».
 * В каждом столбце сверху редактируемые параметры, снизу итоги для дрона.
 * Итоги и «Нет данных» — только из ответа сервера; разница — `compare()` (см. compare.ts).
 */
import { Info, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Schema } from '@/api/client'
import { cn } from '@/shared/lib/cn'
import {
  formatClock,
  formatDuration,
  formatMinutes,
  formatPercent,
  formatRub,
  formatRubPerMin,
  NO_DATA,
} from '@/shared/lib/format'
import { Button, ProvenanceTag, StatusChip, StatusFailIcon, StatusNoDataIcon, StatusRiskIcon } from '@/shared/ui'
import { durationWords, hasWait, isLate, latenessText } from '@/features/results/labels'
import { compare, type CompareKind } from './compare'
import {
  ChargingInput,
  NumberInput,
  PrecipitationInput,
  PresetInput,
  ResetOverride,
  RowProvenance,
  type CellContext,
} from './fields'
import { differenceFor, rowProvenance, SPEED_PATH, tariffPath, type InputDifference, type InputPath } from './inputs'

type VehicleResult = Schema<'VehicleResult'>
type ResultsDiff = Schema<'ScenarioResultsDiff'>

const seconds = (m: Schema<'SecondsDelta'>) => ({ a: m.a_s, b: m.b_s, delta: m.delta_s })
const rub = (m: Schema<'RubDelta'>) => ({ a: m.a_rub, b: m.b_rub, delta: m.delta_rub })
type Finding = Schema<'Finding'>

const GRID = 'grid grid-cols-[148px_minmax(0,1fr)_112px_minmax(0,1fr)] gap-x-3'
const CELL = 'min-w-0 border-t border-sep py-1.5'

// ── Строки параметров ───────────────────────────────────────────────────

interface ParamRow {
  key: string
  label: string
  paths: readonly InputPath[]
  render: (ctx: CellContext) => ReactNode
}

const PARAM_ROWS: readonly ParamRow[] = [
  { key: 'preset', label: 'Погода', paths: ['weather.preset'], render: (ctx) => <PresetInput ctx={ctx} /> },
  {
    key: 'temp-wind',
    label: 'Температура · ветер',
    paths: ['weather.temperature_c', 'weather.wind_ms'],
    render: (ctx) => (
      <div className="flex min-w-0 flex-1 gap-1.5">
        <NumberInput ctx={ctx} path="weather.temperature_c" unit="°C" label="Температура" />
        <NumberInput ctx={ctx} path="weather.wind_ms" unit="м/с" label="Ветер" />
      </div>
    ),
  },
  { key: 'precip', label: 'Осадки', paths: ['weather.precipitation'], render: (ctx) => <PrecipitationInput ctx={ctx} /> },
  {
    key: 'visibility',
    label: 'Видимость',
    paths: ['weather.visibility_m'],
    render: (ctx) => <NumberInput ctx={ctx} path="weather.visibility_m" unit="м" label="Видимость" />,
  },
  {
    key: 'factors-drone',
    label: 'Коэффициенты дрона: скорость · дальность',
    paths: ['weather.factors.drone_speed', 'weather.factors.drone_range'],
    render: (ctx) => (
      <div className="flex min-w-0 flex-1 gap-1.5">
        <NumberInput ctx={ctx} path="weather.factors.drone_speed" unit="×" label="Коэффициент скорости дрона" />
        <NumberInput ctx={ctx} path="weather.factors.drone_range" unit="×" label="Коэффициент дальности дрона" />
      </div>
    ),
  },
  {
    key: 'factors-other',
    label: 'Коэффициенты скорости: автомобиль · вертолёт',
    paths: ['weather.factors.car_speed', 'weather.factors.helicopter_speed'],
    render: (ctx) => (
      <div className="flex min-w-0 flex-1 gap-1.5">
        <NumberInput ctx={ctx} path="weather.factors.car_speed" unit="×" label="Коэффициент скорости автомобиля" />
        <NumberInput ctx={ctx} path="weather.factors.helicopter_speed" unit="×" label="Коэффициент скорости вертолёта" />
      </div>
    ),
  },
  { key: 'charging', label: 'Зарядка на площадке', paths: ['infrastructure.charging_site'], render: (ctx) => <ChargingInput ctx={ctx} /> },
  {
    key: 'forward',
    label: 'Вес прямого груза',
    paths: ['forward.weight_kg'],
    render: (ctx) => <NumberInput ctx={ctx} path="forward.weight_kg" unit="кг" label="Вес прямого груза" />,
  },
  {
    key: 'return',
    label: 'Обратный груз: вес · готов через',
    paths: ['return_cargo.weight_kg', 'return_cargo.ready_after_min'],
    render: (ctx) =>
      ctx.editor.inputs?.return_cargo ? (
        <div className="flex min-w-0 flex-1 gap-1.5">
          <NumberInput ctx={ctx} path="return_cargo.weight_kg" unit="кг" label="Вес обратного груза" />
          <NumberInput ctx={ctx} path="return_cargo.ready_after_min" unit="мин" label="Готовность обратного груза" />
        </div>
      ) : (
        <p className="flex-1 pt-2 type-secondary text-ink-2">Без обратного груза</p>
      ),
  },
  {
    key: 'speed',
    label: 'Скорость дрона',
    paths: [SPEED_PATH],
    render: (ctx) => (
      <div className="flex min-w-0 flex-1 items-start gap-1">
        <NumberInput ctx={ctx} path={SPEED_PATH} unit="км/ч" label="Скорость дрона" placeholder="справочник" />
        {ctx.editor.inputs?.vehicle_overrides.drone?.speed_kmh != null ? <ResetOverride ctx={ctx} what="speed" label="Скорость дрона" /> : null}
      </div>
    ),
  },
  {
    key: 'tariff-fixed',
    label: 'Тариф дрона за вылет',
    paths: [tariffPath('fixed_rub')],
    render: (ctx) => (
      <div className="flex min-w-0 flex-1 items-start gap-1">
        <NumberInput ctx={ctx} path={tariffPath('fixed_rub')} unit="₽/вылет" label="Тариф дрона за вылет" placeholder="тарифа нет" />
        {ctx.editor.inputs?.vehicle_overrides.drone?.tariffs ? <ResetOverride ctx={ctx} what="tariffs" label="Тарифы дрона" /> : null}
      </div>
    ),
  },
  {
    key: 'tariff-km',
    label: 'Тариф дрона за км',
    paths: [tariffPath('per_km_rub')],
    render: (ctx) => <NumberInput ctx={ctx} path={tariffPath('per_km_rub')} unit="₽/км" label="Тариф дрона за км" placeholder="тарифа нет" />,
  },
  {
    key: 'tariff-hour',
    label: 'Тариф дрона за час',
    paths: [tariffPath('per_hour_rub')],
    render: (ctx) => <NumberInput ctx={ctx} path={tariffPath('per_hour_rub')} unit="₽/ч" label="Тариф дрона за час" placeholder="тарифа нет" />,
  },
]

// ── Строки итогов ───────────────────────────────────────────────────────

interface ResultCtx {
  drone: VehicleResult | null
  hasReturn: boolean | null
}

interface ResultRow {
  key: string
  label: ReactNode
  cell: (r: ResultCtx) => ReactNode
  /** Ячейка «Разница» — только из `results` ответа `/scenarios/diff`; `a`, `b` — для «есть ли обратный груз». */
  diff?: (d: ResultsDiff, a: ResultCtx, b: ResultCtx) => ReactNode
}

function Value({ children, strong }: { children: string; strong?: boolean }) {
  const missing = children === NO_DATA
  return (
    <span className={cn('tabular-nums', missing ? 'type-secondary text-ink-3' : strong ? 'type-card-number text-ink' : 'text-[15px] leading-[22px] font-semibold text-ink')}>
      {children}
    </span>
  )
}

function Caption({ children }: { children: ReactNode }) {
  return <span className="block type-hint">{children}</span>
}

/**
 * Ячейка «Разница»: слово по знаку `delta` из API и модуль разности; одинаковые на экране значения столбцов
 * (`a`, `b` из того же ответа) — «без изменений».
 */
function DiffText({
  kind,
  metric,
  format,
}: {
  kind: CompareKind
  metric: { a: number | null; b: number | null; delta: number | null }
  format: (v: number | null | undefined) => string
}) {
  const c = compare(kind, metric.delta, metric.delta !== null && format(metric.a) === format(metric.b))
  if (c.word === null) return <span className="type-secondary text-ink-3">{NO_DATA}</span>
  return (
    <span className="type-secondary text-ink">
      <span className="font-semibold">{c.word}</span>
      {c.amount !== null ? ` на ${format(c.amount)}` : null}
    </span>
  )
}

function FindingList({ findings, empty }: { findings: Finding[]; empty: string }) {
  if (!findings.length) return <span className="type-secondary text-ink-2">{empty}</span>
  return (
    <ul className="grid gap-1.5">
      {findings.map((f, i) => (
        <li key={`${f.code}-${i}`} className="flex items-start gap-1.5 type-secondary text-ink">
          <span className="mt-0.5 shrink-0" aria-hidden>
            {f.severity === 'fail' ? (
              <span className="text-fail"><StatusFailIcon size={14} /></span>
            ) : f.severity === 'insufficient' ? (
              <span className="text-nodata"><StatusNoDataIcon size={14} /></span>
            ) : f.severity === 'risk' ? (
              <span className="text-risk"><StatusRiskIcon size={14} /></span>
            ) : (
              <Info className="size-3.5 text-ink-3" />
            )}
          </span>
          <span className="min-w-0">
            <span className="sr-only">{SEVERITY_TEXT[f.severity]}: </span>
            {f.severity === 'info' ? <span className="text-ink-3">К сведению: </span> : null}
            {f.message}
          </span>
        </li>
      ))}
    </ul>
  )
}

const SEVERITY_TEXT: Record<Finding['severity'], string> = {
  fail: 'Не проходит',
  insufficient: 'Недостаточно данных',
  risk: 'Риск',
  info: 'К сведению',
}

const RESULT_ROWS: readonly ResultRow[] = [
  {
    key: 'status',
    label: 'Статус проверки',
    cell: ({ drone }) => (drone ? <StatusChip status={drone.status} /> : <Value>{NO_DATA}</Value>),
    diff: (d) => (
      <span className="type-secondary text-ink">{d.status_differs ? <b className="font-semibold">другой статус</b> : 'без изменений'}</span>
    ),
  },
  {
    key: 'delivery',
    label: 'Доставка прямого груза',
    cell: ({ drone }) => (
      <>
        <Value strong>{formatDuration(drone?.last_forward_delivery_s)}</Value>
        {drone?.deadline_met === true ? <Caption>в срок</Caption> : null}
        {drone?.deadline_met === false ? <Caption>{isLate(drone.forward_late_s) ? latenessText(drone.forward_late_s) : 'опоздание'}</Caption> : null}
      </>
    ),
    diff: (d) => <DiffText kind="duration" metric={seconds(d.last_forward_delivery)} format={formatDuration} />,
  },
  {
    key: 'returned',
    label: 'Возврат дрона на базу',
    cell: ({ drone }) => <Value>{formatDuration(drone?.returned_to_base_s)}</Value>,
    diff: (d) => <DiffText kind="moment" metric={seconds(d.returned_to_base)} format={formatDuration} />,
  },
  {
    key: 'cost',
    label: 'Стоимость перевозки',
    cell: ({ drone }) => <Value>{formatRub(drone?.cost_total_rub)}</Value>,
    diff: (d) => <DiffText kind="money" metric={rub(d.cost_total)} format={(v) => formatRub(v)} />,
  },
  {
    key: 'downtime',
    label: (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        Потери от простоя <ProvenanceTag kind="synthetic" note="Условная ставка простоя; производство простаивает до доставки последнего места прямого груза" />
      </span>
    ),
    cell: ({ drone }) => {
      const d = drone?.downtime
      if (!d) return <Value>{NO_DATA}</Value>
      if (!d.applies) return <span className="type-secondary text-ink">Простоя нет · {formatRub(0)}</span>
      return (
        <>
          <Value>{formatRub(d.loss_rub)}</Value>
          <Caption>
            {formatMinutes(d.duration_min)} × {d.rate_rub_per_min === null ? 'ставка неизвестна' : formatRubPerMin(d.rate_rub_per_min)}
          </Caption>
        </>
      )
    },
    diff: (d) => <DiffText kind="money" metric={rub(d.downtime_loss)} format={(v) => formatRub(v)} />,
  },
  {
    key: 'total',
    label: 'Итого с простоем',
    cell: ({ drone }) => <Value strong>{formatRub(drone?.total_with_downtime_rub)}</Value>,
    diff: (d) => <DiffText kind="money" metric={rub(d.total_with_downtime)} format={(v) => formatRub(v)} />,
  },
  {
    key: 'return',
    label: 'Обратная загрузка',
    cell: ({ drone, hasReturn }) => {
      if (hasReturn === false) return <span className="type-secondary text-ink-2">Без обратного груза</span>
      if (drone?.return_delivered_s == null) return <Value>{NO_DATA}</Value>
      return (
        <>
          <Value>{formatDuration(drone.return_delivered_s)}</Value>
          <Caption>
            передан на базе · загрузка {formatPercent(drone.load_factor_return)}
            {hasWait(drone.return_wait_s) ? ` · ожидание ${durationWords(drone.return_wait_s)}` : ''}
          </Caption>
        </>
      )
    },
    diff: (d, a, b) =>
      a.hasReturn === false || b.hasReturn === false ? null : (
        <DiffText kind="moment" metric={seconds(d.return_delivered)} format={formatDuration} />
      ),
  },
  {
    key: 'limits',
    label: 'Ограничения',
    cell: ({ drone }) =>
      drone ? (
        <FindingList findings={drone.findings.filter((f) => f.severity === 'fail' || f.severity === 'insufficient')} empty="Ограничений нет" />
      ) : (
        <Value>{NO_DATA}</Value>
      ),
  },
  {
    key: 'risks',
    label: 'Риски',
    cell: ({ drone }) =>
      drone ? (
        <FindingList findings={drone.findings.filter((f) => f.severity === 'risk' || f.severity === 'info')} empty="Рисков не выявлено" />
      ) : (
        <Value>{NO_DATA}</Value>
      ),
  },
]

// ── Таблица ─────────────────────────────────────────────────────────────

function resultCtx(ctx: CellContext): ResultCtx {
  const result = ctx.editor.scenario?.result ?? null
  return {
    drone: result?.vehicles.drone ?? null,
    hasReturn: result ? result.resolved.return_cargo !== null : null,
  }
}

function ColumnHeader({ ctx }: { ctx: CellContext }) {
  const { editor } = ctx
  const s = editor.scenario
  let status: ReactNode
  if (editor.phase !== 'idle') {
    status = (
      <span className="inline-flex items-center gap-1 text-ink-2">
        <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> Пересчитываем…
      </span>
    )
  } else if (editor.hasFieldErrors) {
    status = <span className="font-[550] text-fail">Исправьте поля — сценарий не пересчитан</span>
  } else if (editor.saveError) {
    status = (
      <span className="flex flex-wrap items-center gap-x-2 text-fail">
        <span className="font-[550]">Не сохранено: {editor.saveError.message}</span>
        <Button size="m" variant="secondary" className="h-7" onClick={editor.retry}>
          Повторить
        </Button>
      </span>
    )
  } else if (s && !s.result_matches_inputs) {
    status = <span className="text-risk">Итоги рассчитаны для прежних входов</span>
  } else {
    status = <span className="text-ink-3">Сохранён · {formatClock(s?.updated_at)}</span>
  }
  return (
    <div className="min-w-0 pb-2">
      <h3 className="type-section text-ink">{ctx.columnName}</h3>
      <p className="type-hint" role="status">
        {status}
      </p>
    </div>
  )
}

function rowDiffers(differences: readonly InputDifference[] | undefined, paths: readonly InputPath[]): boolean {
  return paths.some((p) => differenceFor(differences, p) !== null)
}

export function CompareTable({
  base,
  cautious,
  cautiousPlaceholder,
  resultsDiff,
  diffFetching,
}: {
  base: CellContext
  cautious: CellContext | null
  /** Нет осторожного сценария — что показать на месте его столбца и столбца разницы. */
  cautiousPlaceholder: ReactNode
  /** Разности итогов из `/scenarios/diff`; `undefined` — ответа ещё нет или он не получен. */
  resultsDiff: ResultsDiff | undefined
  /** `/scenarios/diff` перечитывается: разности относятся к прежним итогам. */
  diffFetching: boolean
}) {
  // Пока пересчитывается любой столбец или перечитываются разности — «Разница» приглушена:
  // прежнее число не выдаётся за новое.
  const diffStale = Boolean(cautious && (base.editor.busy || cautious.editor.busy || diffFetching))
  const ra = resultCtx(base)
  const rb = cautious ? resultCtx(cautious) : null
  const differences = cautious ? base.differences : undefined

  const valueCell = (ctx: CellContext, content: ReactNode, dim = false) => (
    <div
      className={cn(
        CELL,
        'flex items-start gap-1.5',
        dim && 'transition-opacity duration-(--dur) ease-glass',
        dim && ctx.editor.busy && 'opacity-55',
      )}
      aria-busy={dim && ctx.editor.busy ? true : undefined}
    >
      {content}
    </div>
  )

  const paramCell = (ctx: CellContext, row: ParamRow) =>
    valueCell(
      ctx,
      <>
        {row.render(ctx)}
        <RowProvenance provenance={rowProvenance(ctx.editor.scenario?.result?.resolved.provenance_map, row.paths)} />
      </>,
    )

  const rows = (
    <>
      <h4 className="col-span-full border-t border-sep pt-3 pb-1 type-label text-ink-2">Условия и параметры</h4>
      {PARAM_ROWS.map((row) => (
        <Row key={row.key} label={row.label}>
          {paramCell(base, row)}
          {cautious ? (
            <>
              <div className={cn(CELL, 'pt-3 type-secondary')}>
                {rowDiffers(differences, row.paths) ? <span className="font-semibold text-ink">различается</span> : null}
              </div>
              {paramCell(cautious, row)}
            </>
          ) : null}
        </Row>
      ))}

      <h4 className="col-span-full mt-3 flex items-center gap-2 border-t border-sep pt-3 pb-1 type-label text-ink-2">
        Итоги для дрона
        <ProvenanceTag kind="synthetic" note="Расчёт по модели на модельных данных. Проверка модели — не допуск к полёту" />
      </h4>
      {RESULT_ROWS.map((row) => (
        <Row key={row.key} label={row.label}>
          {valueCell(base, <div className="min-w-0">{row.cell(ra)}</div>, true)}
          {cautious && rb ? (
            <>
              <div
                className={cn(CELL, 'pt-2 transition-opacity duration-(--dur) ease-glass', diffStale && 'opacity-55')}
                aria-busy={diffStale || undefined}
              >
                {row.diff ? (
                  resultsDiff ? (
                    row.diff(resultsDiff, ra, rb)
                  ) : diffFetching ? null : (
                    <span className="type-secondary text-ink-3">{NO_DATA}</span>
                  )
                ) : null}
              </div>
              {valueCell(cautious, <div className="min-w-0">{row.cell(rb)}</div>, true)}
            </>
          ) : null}
        </Row>
      ))}
    </>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Заголовки столбцов — вне прокрутки; одинаковый запас под полосу прокрутки держит столбцы ровно. */}
      <div className={cn(GRID, 'shrink-0 overflow-y-hidden px-5 [scrollbar-gutter:stable]')}>
        <div className="self-end pb-2 type-label">Параметр</div>
        <ColumnHeader ctx={base} />
        {cautious ? (
          <>
            <div className="min-w-0 self-end pb-2">
              <h3 className="type-section text-ink">Разница</h3>
              <p className="type-hint">осторожный к базовому</p>
            </div>
            <ColumnHeader ctx={cautious} />
          </>
        ) : (
          <div className="col-span-2 self-end pb-2">
            <h3 className="type-section text-ink">Осторожный</h3>
            <p className="type-hint">не создан</p>
          </div>
        )}
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 [scrollbar-gutter:stable]">
        {cautious ? (
          <div className={GRID}>{rows}</div>
        ) : (
          <div className={GRID}>
            <div className="col-span-2 grid grid-cols-[148px_minmax(0,1fr)] gap-x-3">{rows}</div>
            <div className="col-span-2 border-t border-sep pt-3">{cautiousPlaceholder}</div>
          </div>
        )}
      </div>
    </div>
  )
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className={cn(CELL, 'pt-2.5 type-secondary text-ink-2')}>{label}</div>
      {children}
    </>
  )
}
