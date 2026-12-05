/**
 * Карточка «Потери от простоя» (DESIGN §3.1 п. 2, SPEC §17.5, ARCHITECTURE §7.6).
 *
 * Сумма, минуты и ставка — из результата для выбранного транспорта (`vehicles[mode].downtime`):
 * «Дрон · 28 мин × 10 000 ₽/мин = 280 000 ₽». Есть рекомендация — у лучшего варианта суммы нет, у остальных —
 * «+ n ₽» сверх лучшего (`downtime_vs_best`). Переключатель «Производство простаивает» и поле ставки —
 * только если переданы обработчики; без них (план рейса) ставка и признак показываются текстом.
 * Пустая ставка — «ставка неизвестна», сумма «Нет данных». Простоя нет — «Простоя нет · 0 ₽».
 */
import { ChevronRight } from 'lucide-react'
import { cn } from '@/shared/lib/cn'
import { formatMinutes, formatRub, formatRubDelta, formatRubPerMin, isPresent, NO_DATA } from '@/shared/lib/format'
import { Card, MODE_NAME, Switch, type Mode } from '@/shared/ui'
import { CommitNumberField } from './fields/CommitNumberField'
import { RULES } from './fields/rules'
import { downtimeAssumption, type CalculationResult, type Provenance, type Source } from './labels'
import { Prov } from './Prov'

export interface DowntimeCardProps {
  result: CalculationResult | null
  /** Выбранный транспорт: его минуты и сумма. */
  mode: Mode
  /** Признак и ставка из условий (черновик или заявка): показываются и до расчёта. */
  applies: boolean
  rate: number | null
  /** Нет обработчика — признак не редактируется. */
  onAppliesChange?: (applies: boolean) => void
  /** Нет обработчика — ставка не редактируется (план рейса: ставка из заявки). */
  onRateChange?: (rate: number | null) => void
  /** Происхождение ставки (`resolved.provenance_map.downtime_rate_rub_per_min`). */
  rateProvenance?: Provenance | null
  pending?: boolean
  sources?: readonly Source[] | null
  className?: string
}

/** Порог показывается целыми рублями. */
function formatRatePerMinWhole(rate: number): string {
  return formatRubPerMin(rate, { maxFraction: 0 })
}

export function DowntimeCard({
  result,
  mode,
  applies,
  rate,
  onAppliesChange,
  onRateChange,
  rateProvenance,
  pending,
  sources,
  className,
}: DowntimeCardProps) {
  const vr = result?.vehicles[mode] ?? null
  const dt = vr?.downtime ?? null
  const breakEven = result?.break_even ?? null
  const assumption = downtimeAssumption(result)

  let big: string | null = null
  let caption: string | null = null
  const best = result?.recommendation.mode ?? null
  if (applies && result && best === mode && vr?.status === 'pass') {
    // Лучший вариант: потери от простоя не указываются — остальные варианты показывают потери сверх него.
    caption = `${MODE_NAME[mode]} — лучший вариант: остальные показывают потери от простоя сверх него`
  } else if (applies && result && best !== null && dt && dt.applies) {
    big = formatRubDelta(result.downtime_vs_best[mode])
    caption = `${MODE_NAME[mode]} · сверх лучшего варианта (${MODE_NAME[best].toLowerCase()})`
  } else if (applies && result) {
    if (dt && dt.applies) {
      big = formatRub(dt.loss_rub)
      caption = isPresent(dt.rate_rub_per_min)
        ? `${MODE_NAME[mode]} · ${formatMinutes(dt.duration_min)} × ${formatRubPerMin(dt.rate_rub_per_min)} = ${formatRub(dt.loss_rub)}`
        : `${MODE_NAME[mode]} · ${formatMinutes(dt.duration_min)} × ставка неизвестна`
    } else if (vr && vr.status !== 'pass') {
      big = NO_DATA
      caption = `${MODE_NAME[mode]}: ${vr.status === 'fail' ? 'не проходит проверку модели' : 'недостаточно данных'} — время доставки не определено`
    } else {
      big = NO_DATA
    }
  }

  return (
    <Card className={cn('gap-2', className)} aria-busy={pending || undefined}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-section text-ink">Потери от простоя</h3>
        <Prov value={rateProvenance} sources={sources} />
      </div>

      {onAppliesChange ? (
        <Switch label="Производство простаивает" checked={applies} onCheckedChange={onAppliesChange} className="[&_label]:type-secondary [&_label]:font-[550]" />
      ) : (
        <p className="type-secondary text-ink-2">{applies ? 'Производство простаивает' : 'Простоя производства нет'}</p>
      )}

      {!applies ? (
        <p className="text-[15px] leading-[22px] text-ink">Простоя нет · {formatRub(0)}</p>
      ) : (
        <>
          <div className={cn('grid gap-0.5 transition-opacity duration-(--dur-fast)', pending && 'opacity-60')}>
            {result && big === null && caption ? null : result ? (
              <span className={cn('type-big tabular-nums', big === NO_DATA ? 'text-[20px] leading-[34px] text-ink-3' : 'text-fail')}>
                {big ?? NO_DATA}
              </span>
            ) : (
              <span className="type-secondary text-ink-3">Появится после расчёта</span>
            )}
            {caption ? <span className="type-secondary text-ink-2 tabular-nums">{caption}</span> : null}
          </div>

          {onRateChange ? (
            <CommitNumberField
              fieldKey="downtime_rate_rub_per_min"
              label="Ставка простоя"
              unit="₽ за минуту простоя"
              value={rate}
              onCommit={onRateChange}
              rule={RULES.downtimeRate}
              invalidCommit="keep"
              placeholder="неизвестна"
              hint={rate === null ? 'Ставка неизвестна — сумма «Нет данных»' : undefined}
            />
          ) : (
            <p className="type-secondary text-ink-2">
              Ставка: <b className={cn('font-semibold', rate === null ? 'text-ink-3' : 'text-ink')}>{rate === null ? 'нет данных' : formatRubPerMin(rate)}</b>
            </p>
          )}

          {breakEven ? (
            <p className="type-hint">
              {isPresent(breakEven.rate_rub_per_min)
                ? `Дрон выгоднее автомобиля при простое дороже ${formatRatePerMinWhole(breakEven.rate_rub_per_min)}`
                : breakEven.note}
            </p>
          ) : null}
        </>
      )}

      {assumption ? (
        <details className="group">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-field text-[12px] leading-4 font-[550] text-ink-3 focus-ring hover:text-ink [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
            Допущение модели
          </summary>
          <p className="mt-1 type-hint">{assumption}</p>
        </details>
      ) : null}
    </Card>
  )
}
