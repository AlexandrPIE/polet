/**
 * «Оценка DeepSeek» на экране расчёта (ARCHITECTURE §17.4).
 *
 * Запрос — только по кнопке «Получить оценку DeepSeek». Backend ищет похожие модельные сценарии, отправляет их
 * модели и проверяет ответ; здесь — показ: значения, прошедшие проверку, ID использованных записей, объяснение,
 * ограничения, итог проверки рейса формулой. Расчёт по формуле остаётся на экране в любом случае.
 *
 * - Входы формы изменились — оценка помечается устаревшей и в сравнение не попадает.
 * - Поздний ответ на прежний запрос не заменяет более новый (`estimateStore`).
 * - Сравнение с оценкой DeepSeek (время и стоимость дрона, простой по правилу) считает backend; здесь — таблица.
 */
import { Sparkles } from 'lucide-react'
import { useId } from 'react'
import { isApiError } from '@/api/client'
import type { CalcInputs } from '@/features/planning/draft'
import { cn } from '@/shared/lib/cn'
import { formatAtDate, formatDistance, formatDuration, formatMass, formatRub, NO_DATA, plural } from '@/shared/lib/format'
import { Banner, Button, Card, MODE_NAME, ProvenanceTag, Skeleton, StatusChip, Switch } from '@/shared/ui'
import { useAiStatus, useCreateEstimate, useEstimate, type AiEstimate } from './api'
import { inputsKey, useEstimateStore } from './estimateStore'

export interface DeepSeekEstimateCardProps {
  /** Проверенные входы формы; `null` — форма неполна, оценку запросить нельзя. */
  inputs: CalcInputs | null
  orderId: string | null
}

const FAILED_STATUSES: ReadonlySet<AiEstimate['status']> = new Set(['rejected', 'not_configured', 'unavailable', 'timeout', 'invalid_response'])

const WEATHER_TEXT: Record<string, string> = { favorable: 'благоприятная', cautious: 'осторожная', adverse: 'неблагоприятная', custom: 'своя' }

export function DeepSeekEstimateCard({ inputs, orderId }: DeepSeekEstimateCardProps) {
  const titleId = useId()
  const status = useAiStatus()
  const create = useCreateEstimate()
  const shown = useEstimateStore((s) => s.shown)
  const useInComparison = useEstimateStore((s) => s.useInComparison)
  const setUseInComparison = useEstimateStore((s) => s.setUseInComparison)
  const estimate = useEstimate(shown?.estimateId ?? null)

  const currentKey = inputs ? inputsKey(inputs) : null
  const data = estimate.data ?? null
  const stale = data !== null && shown !== null && shown.inputsKey !== currentKey
  const provider = status.data
  const configured = provider?.configured ?? false

  function request() {
    if (!inputs) return
    const store = useEstimateStore.getState()
    const ticket = store.begin()
    const key = inputsKey(inputs)
    create.mutate(
      { inputs, orderId },
      { onSuccess: (result) => void useEstimateStore.getState().accept(ticket, { estimateId: result.id, inputsKey: key }) },
    )
  }

  const failed = data ? FAILED_STATUSES.has(data.status) : false
  const comparisonOn = useInComparison && !!data?.usable_in_calculation && !!data.comparison && !stale

  return (
    <Card as="section" aria-labelledby={titleId} aria-busy={create.isPending || undefined} className="gap-2.5">
      <div className="flex items-center justify-between gap-3">
        <h3 id={titleId} className="flex items-center gap-2 type-section text-ink">
          <Sparkles aria-hidden className="size-4 text-blue" />
          Оценка DeepSeek
        </h3>
        <ProvenanceTag kind="synthetic" note="Оценка языковой модели по модельным сценариям. Не допуск к полёту" />
      </div>

      <ProviderNote provider={provider} loading={status.isPending} />

      <Button
        variant={data && !stale ? 'secondary' : 'primary'}
        block
        loading={create.isPending}
        disabled={!inputs || !configured || create.isPending}
        onClick={request}
        icon={<Sparkles aria-hidden className="size-4" />}
      >
        {data && stale ? 'Обновить оценку DeepSeek' : 'Получить оценку DeepSeek'}
      </Button>
      {!inputs ? <p className="type-hint">Заполните форму расчёта.</p> : null}
      {create.isError ? (
        <Banner tone="fail" role="alert" title="Запрос не выполнен">
          {isApiError(create.error) ? create.error.message : 'Не удалось получить оценку'}.
        </Banner>
      ) : null}

      {shown && estimate.isPending ? <Skeleton className="h-24" rounded="card" /> : null}
      {shown && estimate.isError ? (
        <Banner tone="risk" role="status">
          Сохранённая оценка не найдена — запросите новую.
        </Banner>
      ) : null}

      {data ? (
        <div className={cn('grid gap-2.5', stale && 'opacity-60')}>
          {stale ? (
            <Banner tone="risk" role="status" title="Оценка устарела">
              Параметры расчёта изменились после запроса. Оценка относится к прежним данным и в сравнение не попадает.
            </Banner>
          ) : null}
          {failed ? (
            <Banner tone="fail" role="status" title={STATUS_TITLE[data.status]}>
              {data.status_message}
            </Banner>
          ) : data.status === 'partial' ? (
            <Banner tone="risk" role="status" title="Оценка принята частично">
              {data.status_message}
            </Banner>
          ) : null}

          <FlightCheck data={data} />
          <Values data={data} />
          <Records data={data} />

          {data.explanation ? (
            <div className="grid gap-1">
              <h4 className="type-label">Объяснение модели</h4>
              <p className="text-[13px] leading-[18px] text-ink-2">{data.explanation}</p>
            </div>
          ) : null}
          <TextList title="Ограничения" items={data.limitations} />
          <TextList title="Недостающие данные" items={data.missing_data} />
          <TextList title="Не прошло проверку на сервере" items={data.validation_issues} tone="risk" />

          {data.usable_in_calculation && data.comparison ? (
            <div className="grid gap-2 border-t border-sep pt-2.5">
              <Switch
                checked={comparisonOn}
                disabled={stale}
                onCheckedChange={setUseInComparison}
                label="Учесть оценку в сравнении"
                description={stale ? 'Недоступно: оценка устарела' : 'Время и стоимость дрона — из оценки DeepSeek, простой — по правилу расчёта'}
              />
              {comparisonOn ? <Comparison comparison={data.comparison} /> : null}
            </div>
          ) : null}

          <details className="group text-[12px] leading-4 text-ink-3">
            <summary className="w-fit cursor-pointer list-none rounded-field font-[550] focus-ring hover:text-ink [&::-webkit-details-marker]:hidden">
              О запросе
            </summary>
            <p className="mt-1">
              {data.model ?? 'модель не указана'} · {formatAtDate(data.created_at)} · запрос {data.prompt_version} · формула{' '}
              {data.formula_version} · набор сценариев v{data.dataset_version} · № {data.id.slice(0, 8)}
            </p>
          </details>
        </div>
      ) : null}
    </Card>
  )
}

const STATUS_TITLE: Record<AiEstimate['status'], string> = {
  ok: 'Оценка получена',
  partial: 'Оценка принята частично',
  rejected: 'Ответ модели отклонён проверкой',
  not_configured: 'Модель не настроена',
  unavailable: 'Сервис модели недоступен',
  timeout: 'Модель не ответила вовремя',
  invalid_response: 'Некорректный ответ модели',
}

function ProviderNote({ provider, loading }: { provider: ReturnType<typeof useAiStatus>['data']; loading: boolean }) {
  if (loading) return <Skeleton className="h-8" />
  if (!provider) return <p className="type-hint">Не удалось узнать, настроена ли модель.</p>
  if (!provider.configured) {
    return (
      <p className="text-[12px] leading-4 text-ink-3">
        Модель не настроена — нет настроек: {provider.missing.join(', ')} (файл backend/.env.local). Расчёт по формуле работает без неё.
      </p>
    )
  }
  return (
    <p className="text-[12px] leading-4 text-ink-3">
      По кнопке параметры расчёта (без названий точек) и похожие сценарии отправляются в{' '}
      <b className="font-semibold text-ink-2">{provider.provider_host}</b> ({provider.model}).
    </p>
  )
}

function FlightCheck({ data }: { data: AiEstimate }) {
  const check = data.flight_check
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-[13px] leading-[18px] text-ink-2">Проверка рейса по формуле</span>
      <StatusChip status={check.status} />
      {check.status !== 'pass' ? (
        <p role="note" className="w-full text-[12px] leading-4 font-[550] text-fail">
          {check.message} Оценка DeepSeek эту проверку не отменяет.
        </p>
      ) : null}
    </div>
  )
}

function Values({ data }: { data: AiEstimate }) {
  const e = data.estimate
  const f = data.flight_check
  const rows: { label: string; deepseek: string; formula: string; hint?: string }[] = [
    { label: 'Стоимость доставки', deepseek: formatRub(e.cost_rub), formula: formatRub(f.formula_cost_rub) },
    { label: 'Время доставки', deepseek: formatDuration(e.delivery_duration_s), formula: formatDuration(f.formula_delivery_duration_s) },
    {
      label: 'Дальность на заряде',
      deepseek: formatDistance(e.usable_range_m),
      formula: formatDistance(f.formula_usable_range_m),
      hint: 'Оценка модели, не допуск к полёту',
    },
  ]
  return (
    <table className="w-full text-[13px] leading-[18px]">
      <caption className="sr-only">Оценка DeepSeek и расчёт по формуле</caption>
      <thead>
        <tr className="text-left text-[12px] leading-4 text-ink-3">
          <th scope="col" className="pb-1 font-[450]">Показатель</th>
          <th scope="col" className="pb-1 text-right font-[450]">DeepSeek</th>
          <th scope="col" className="pb-1 text-right font-[450]">Формула</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-t border-sep">
            <th scope="row" className="py-1 pr-2 text-left font-[450] text-ink-2">
              {r.label}
              {r.hint ? <span className="block text-[11px] leading-4 text-ink-3">{r.hint}</span> : null}
            </th>
            <td className={cn('py-1 text-right font-semibold tabular-nums', r.deepseek === NO_DATA ? 'font-[450] text-ink-3' : 'text-blue')}>
              {r.deepseek}
            </td>
            <td className="py-1 pl-2 text-right tabular-nums text-ink-2">{r.formula}</td>
          </tr>
        ))}
        <tr className="border-t border-sep">
          <th scope="row" className="py-1 pr-2 text-left font-[450] text-ink-2">
            Расстояние маршрута
            <span className="block text-[11px] leading-4 text-ink-3">
              {data.drone_route === 'direct' ? 'Прямой маршрут' : 'Маршрут с обходом'}, по геометрии карты — модель его не меняет
            </span>
          </th>
          <td colSpan={2} className="py-1 text-right font-semibold tabular-nums text-ink">
            {formatDistance(data.route_distance_m)}
          </td>
        </tr>
      </tbody>
    </table>
  )
}

function Records({ data }: { data: AiEstimate }) {
  const r = data.retrieval
  const used = data.used_record_ids
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="type-label">Модельные сценарии</h4>
        <span className="text-[12px] leading-4 text-ink-3">
          найдено {r.count}, использовано {used.length}
        </span>
      </div>
      <p className="text-[12px] leading-4 text-ink-3">
        Синтетический набор Pilot (не история полётов) и синтетический набор команды. Признаки поиска: {r.features.join(', ')}.
      </p>
      {used.length ? (
        <ul aria-label="ID использованных записей" className="flex flex-wrap gap-1">
          {used.map((id) => (
            <li key={id} className="rounded-pill border border-field-line px-2 py-[1px] font-mono text-[11px] leading-4 text-ink-2">
              {id}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] leading-4 text-ink-3">Модель не сослалась ни на одну запись.</p>
      )}
      {r.warnings.map((w) => (
        <p key={w} className="text-[12px] leading-4 font-[550] text-risk">
          {w}
        </p>
      ))}
      <details className="group rounded-[10px] border border-sep px-2 py-1.5">
        <summary className="cursor-pointer text-[12px] leading-4 font-semibold text-ink-2 focus-ring">
          Найденные записи ({r.records.length + r.team_records.length})
        </summary>
        <ul className="mt-1.5 grid gap-1">
          {r.records.map((rec) => (
            <li key={rec.id} className="grid gap-0.5 border-t border-sep pt-1 text-[12px] leading-4 text-ink-2 first:border-t-0 first:pt-0">
              <span className="font-mono text-[11px] text-ink">{rec.id}</span>
              <span>
                {rec.drone.name} · {formatDistance(rec.route_distance_m)} · {formatMass(rec.cargo_weight_kg)} · погода{' '}
                {WEATHER_TEXT[rec.weather.preset] ?? rec.weather.preset}
              </span>
              <span className="text-ink-3">
                {rec.status === 'pass'
                  ? `${formatRub(rec.model_cost_rub)} · ${formatDuration(rec.model_delivery_duration_s)}`
                  : 'не проходит проверку модели — показателей нет'}
              </span>
            </li>
          ))}
          {r.team_records.map((rec) => (
            <li key={rec.id} className="grid gap-0.5 border-t border-sep pt-1 text-[12px] leading-4 text-ink-2">
              <span className="font-mono text-[11px] text-ink">{rec.id}</span>
              <span>
                {rec.transport_type} · {formatDistance(rec.distance_m)} · {formatRub(rec.cost_rub)}
              </span>
              <span className="text-ink-3">Набор команды: без массы, погоды и времени</span>
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-[12px] leading-4 text-ink-3">
          Средние по найденным: {formatRub(r.averages.cost_rub)}, {formatDuration(r.averages.delivery_duration_s)} — по{' '}
          {r.averages.records_with_values_count}{' '}
          {plural(r.averages.records_with_values_count, ['сценарию', 'сценариям', 'сценариям'])} с показателями.
        </p>
      </details>
    </div>
  )
}

function TextList({ title, items, tone }: { title: string; items: string[]; tone?: 'risk' }) {
  if (!items.length) return null
  return (
    <div className="grid gap-1">
      <h4 className="type-label">{title}</h4>
      <ul className={cn('grid list-disc gap-0.5 pl-4 text-[12px] leading-4', tone === 'risk' ? 'text-risk' : 'text-ink-2')}>
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  )
}

function Comparison({ comparison }: { comparison: NonNullable<AiEstimate['comparison']> }) {
  const rec = comparison.recommendation_with_estimate
  const base = comparison.recommendation_formula
  return (
    <div className="grid gap-2">
      <table className="w-full text-[12px] leading-4">
        <caption className="sr-only">Сравнение транспорта с оценкой DeepSeek для дрона</caption>
        <thead>
          <tr className="text-left text-ink-3">
            <th scope="col" className="pb-1 font-[450]">Транспорт</th>
            <th scope="col" className="pb-1 text-right font-[450]">Время</th>
            <th scope="col" className="pb-1 text-right font-[450]">Доставка</th>
            {comparison.downtime_applies ? <th scope="col" className="pb-1 text-right font-[450]">Простой</th> : null}
            <th scope="col" className="pb-1 text-right font-[450]">Итого</th>
          </tr>
        </thead>
        <tbody>
          {comparison.rows.map((row) => (
            <tr key={`${row.mode}-${row.source}`} className="border-t border-sep">
              <th scope="row" className="py-1 text-left font-[550] text-ink">
                {MODE_NAME[row.mode]}
                <span className="block text-[11px] font-[450] text-ink-3">{row.source === 'deepseek_estimate' ? 'оценка DeepSeek' : 'формула'}</span>
              </th>
              <td className="py-1 text-right tabular-nums">{formatDuration(row.delivery_duration_s)}</td>
              <td className="py-1 text-right tabular-nums">{formatRub(row.cost_rub)}</td>
              {comparison.downtime_applies ? <td className="py-1 text-right tabular-nums">{formatRub(row.downtime_loss_rub)}</td> : null}
              <td className="py-1 text-right font-semibold tabular-nums">{formatRub(row.total_rub)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[12px] leading-4 text-ink-2">
        С оценкой DeepSeek: <b className="font-semibold text-ink">{rec.mode ? MODE_NAME[rec.mode] : NO_DATA}</b> — {rec.reason}
        {base.mode !== rec.mode ? ` По формуле: ${base.mode ? MODE_NAME[base.mode].toLowerCase() : 'нет рекомендации'}.` : ''}
      </p>
      <ul className="grid list-disc gap-0.5 pl-4 text-[12px] leading-4 text-ink-3">
        {comparison.used_metrics.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
    </div>
  )
}
