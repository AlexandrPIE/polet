/**
 * Три карточки транспорта — радиогруппа (DESIGN §3.1 п. 1, §6, §8). Выбранная определяет маршрут на карте
 * и карточку простоя. Данные — только свойствами: карточки переиспользует план рейса (T3E).
 *
 * В карточке: значок, название, метка «Лучший вариант» (вся карточка зелёная), статус; причина, если не проходит; время доставки
 * последней части прямого груза; стоимость доставки (перевозка, без простоя) и рядом — отдельно потери
 * от простоя: у лучшего варианта их нет, у остальных — «+ n ₽» сверх лучшего (`downtime_vs_best`);
 * сравнение с автомобилем из `vs_car`. Все числа — из результата; `null` — «Нет данных».
 */
import { Check, RotateCw } from 'lucide-react'
import { useRef, type KeyboardEvent } from 'react'
import { cn } from '@/shared/lib/cn'
import { formatDistance, formatDuration, formatRub, formatRubDelta, formatRubPerMin, isPresent, NO_DATA } from '@/shared/lib/format'
import { Button, Card, ModeIcon, MODE_NAME, Skeleton, StatusChip, TextButton, type Mode } from '@/shared/ui'
import { isNonZeroDiff, MODES, primaryReason, roadFinding, type CalculationResult, type Source, type VehicleResult } from './labels'
import { Prov } from './Prov'

/** Состояние дорожного маршрута для карточки автомобиля. */
export interface CarRoadState {
  /** `loading` — маршрут строится; `failed` — не найден; `ready` — есть. */
  status: 'loading' | 'ready' | 'failed'
  /** Причина отсутствия маршрута — по-русски. */
  reason?: string | null
  onRetry?: () => void
  retrying?: boolean
}

export interface TransportCardsProps {
  /** `null` — результата нет (пока считается или форма не заполнена). */
  result: CalculationResult | null
  selectedMode: Mode
  onSelectMode: (mode: Mode) => void
  /** Идёт пересчёт: числа приглушены, вёрстка не прыгает. */
  pending?: boolean
  carRoad?: CarRoadState
  /** «Все причины» — открыть лист «Детали расчёта» на вкладке рисков. */
  onShowReasons?: (mode: Mode) => void
  sources?: readonly Source[] | null
  /** Подпись времени: «доставка» (свободный расчёт) или своя. */
  timeLabel?: string
  /** Строка «против автомобиля» в карточках; выключается, если рядом есть «Выгода дрона». */
  compareWithCar?: boolean
  className?: string
}

export function TransportCards({
  result,
  selectedMode,
  onSelectMode,
  pending,
  carRoad,
  onShowReasons,
  sources,
  timeLabel = 'доставка',
  compareWithCar = true,
  className,
}: TransportCardsProps) {
  const refs = useRef<Partial<Record<Mode, HTMLDivElement | null>>>({})
  const fastest = fastestModes(result)

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>, mode: Mode) {
    const i = MODES.indexOf(mode)
    let next: Mode | null = null
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = MODES[(i + 1) % MODES.length]!
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = MODES[(i - 1 + MODES.length) % MODES.length]!
    else if (e.key === 'Home') next = MODES[0]!
    else if (e.key === 'End') next = MODES[MODES.length - 1]!
    else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      onSelectMode(mode)
      return
    }
    if (next) {
      e.preventDefault()
      onSelectMode(next)
      refs.current[next]?.focus()
    }
  }

  return (
    <div role="radiogroup" aria-label="Вид транспорта" aria-busy={pending || undefined} className={cn('grid gap-2', className)}>
      {MODES.map((mode) => (
        <ModeCard
          key={mode}
          mode={mode}
          vr={result?.vehicles[mode] ?? null}
          result={result}
          selected={mode === selectedMode}
          pending={pending}
          carRoad={mode === 'car' ? carRoad : undefined}
          onSelect={() => onSelectMode(mode)}
          onKeyDown={(e) => onKeyDown(e, mode)}
          onShowReasons={onShowReasons ? () => onShowReasons(mode) : undefined}
          radioRef={(el) => {
            refs.current[mode] = el
          }}
          sources={sources}
          timeLabel={timeLabel}
          compareWithCar={compareWithCar}
          fastest={fastest.has(mode)}
        />
      ))}
    </div>
  )
}

function ModeCard({
  mode,
  vr,
  result,
  selected,
  pending,
  carRoad,
  onSelect,
  onKeyDown,
  onShowReasons,
  radioRef,
  sources,
  timeLabel,
  compareWithCar,
  fastest,
}: {
  mode: Mode
  vr: VehicleResult | null
  result: CalculationResult | null
  selected: boolean
  pending?: boolean
  carRoad?: CarRoadState
  onSelect: () => void
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void
  onShowReasons?: () => void
  radioRef: (el: HTMLDivElement | null) => void
  sources?: readonly Source[] | null
  timeLabel: string
  compareWithCar: boolean
  /** Самая быстрая доставка среди вариантов, прошедших проверку: время выделено зелёным. */
  fastest: boolean
}) {
  const recommended = result?.recommendation.mode === mode
  const roadLoading = mode === 'car' && carRoad?.status === 'loading'
  const roadFail = mode === 'car' ? roadFinding(vr) : null
  const roadFailed = mode === 'car' && !roadLoading && (roadFail !== null || carRoad?.status === 'failed')
  const reason = vr && vr.status !== 'pass' && !roadFailed ? primaryReason(vr) : null
  const reasonsCount = vr ? vr.findings.filter((f) => f.severity === 'fail' || f.severity === 'insufficient').length : 0
  const downtimeApplies = vr?.downtime?.applies ?? result?.resolved.downtime_applies ?? true

  return (
    <Card
      selected={selected}
      tone={recommended ? 'best' : 'default'}
      dimmed={pending && vr !== null}
      className="gap-1.5 p-0"
      onClick={onSelect}
    >
      <div
        ref={radioRef}
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        onKeyDown={onKeyDown}
        aria-label={cardLabel(mode, vr, recommended, roadLoading, roadFailed, result, fastest)}
        className="grid cursor-pointer gap-1.5 rounded-card px-3 pt-3 pb-2 outline-none focus-visible:shadow-(--focus-ring)"
      >
        {/* строка 1: значок, название, метка, статус */}
        <div className="flex items-center gap-2">
          <ModeIcon mode={mode} chip />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-[15px] leading-5 font-semibold text-ink">{MODE_NAME[mode]}</span>
            {recommended ? (
              <span className="inline-flex items-center gap-1 border border-ok-line bg-ok-bg px-1.5 text-[11px] leading-[17px] font-semibold text-ok">
                <Check aria-hidden className="size-3" />
                Лучший вариант
              </span>
            ) : null}
          </span>
          {roadLoading ? (
            <Skeleton className="h-[22px] w-[86px]" rounded="pill" />
          ) : vr ? (
            <span aria-hidden>
              <StatusChip status={vr.status} short focusable={false} />
            </span>
          ) : (
            <Skeleton className="h-[22px] w-[86px]" rounded="pill" />
          )}
        </div>

        {roadLoading ? (
          <div className="grid gap-1.5" aria-busy="true">
            <span className="type-secondary text-ink-2">Строим маршрут по дорогам…</span>
            <Skeleton className="h-4 w-2/3" rounded="pill" />
          </div>
        ) : roadFailed ? (
          <div className="grid gap-0.5">
            <span className="text-[13px] leading-[18px] font-semibold text-ink">Маршрут по дорогам не найден</span>
            <span className="type-secondary text-ink-2">{carRoad?.reason ?? roadFail?.message ?? NO_DATA}</span>
          </div>
        ) : (
          <>
            {/* строка 2: причина, если не проходит */}
            {reason ? <p className="line-clamp-2 type-secondary text-ink-2">{reason.message}</p> : null}
            {/* строка 3: время доставки; у автомобиля — длина по дороге */}
            <div className="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-0.5 text-[13px] leading-[18px] text-ink-2">
              <span>
                {timeLabel} <Value text={vr ? formatDuration(vr.last_forward_delivery_s) : null} color={fastest ? 'text-ok' : undefined} />
              </span>
              {mode === 'car' ? (
                <span className="text-[12px] leading-4">
                  <CarAside vr={vr} result={result} sources={sources} />
                </span>
              ) : null}
            </div>
          </>
        )}

        {/* строка 4: стоимость доставки (без простоя) и отдельно — потери от простоя */}
        {roadLoading ? null : (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
            <div className="grid min-w-0">
              <span className="type-hint">Стоимость доставки</span>
              <span
                className={cn(
                  'text-[20px] leading-[26px] font-[650] tabular-nums',
                  vr && isPresent(vr.cost_total_rub) ? 'text-ink' : 'text-[15px] leading-[26px] font-[450] text-ink-3',
                )}
              >
                {vr ? formatRub(vr.cost_total_rub) : NO_DATA}
              </span>
            </div>
            {downtimeApplies && !recommended ? (
              <DowntimeAside vr={vr} extra={result?.downtime_vs_best[mode] ?? null} hasBest={Boolean(result?.recommendation.mode)} />
            ) : null}
          </div>
        )}

        {/* строка 5: сравнение с автомобилем — доставка и простой по отдельности */}
        {roadLoading || mode === 'car' || !compareWithCar ? null : <VsCar vr={vr} />}
      </div>

      {(reason && onShowReasons && reasonsCount > 0) || (roadFailed && carRoad?.onRetry) ? (
        <div className="flex items-center justify-between gap-2 border-t border-sep px-1.5 py-0.5">
          {reason && onShowReasons ? (
            <TextButton
              onClick={(e) => {
                e.stopPropagation()
                onShowReasons()
              }}
            >
              Все причины{reasonsCount > 1 ? ` · ${reasonsCount}` : ''}
            </TextButton>
          ) : (
            <span />
          )}
          {roadFailed && carRoad?.onRetry ? (
            <Button
              size="m"
              variant="ghost"
              loading={carRoad.retrying}
              icon={<RotateCw aria-hidden className="size-4" />}
              onClick={(e) => {
                e.stopPropagation()
                carRoad.onRetry?.()
              }}
            >
              Повторить
            </Button>
          ) : null}
        </div>
      ) : (
        <span className="h-0.5" aria-hidden />
      )}
    </Card>
  )
}

/** Значение строки карточки; `color` — класс цвета вместо обычного (самая быстрая доставка — зелёным). */
function Value({ text, color }: { text: string | null; color?: string }) {
  const missing = text === null || text === NO_DATA
  return <b className={cn('font-semibold tabular-nums', missing ? 'font-[450] text-ink-3' : (color ?? 'text-ink'))}>{missing ? NO_DATA : text}</b>
}

/**
 * Варианты с самой быстрой доставкой: минимум `last_forward_delivery_s` (считает backend) среди прошедших проверку.
 * Не проходящий проверку вариант быстрым не называется — он не долетит. При равенстве выделяются все.
 */
function fastestModes(result: CalculationResult | null): Set<Mode> {
  if (!result) return new Set()
  const times = MODES.flatMap((m) => {
    const vr = result.vehicles[m]
    return vr && vr.status === 'pass' && isPresent(vr.last_forward_delivery_s) ? [[m, vr.last_forward_delivery_s] as const] : []
  })
  if (times.length < 2) return new Set()
  const min = Math.min(...times.map(([, t]) => t))
  return new Set(times.filter(([, t]) => t === min).map(([m]) => m))
}

/**
 * Потери от простоя рядом с ценой доставки. У лучшего варианта (рекомендации) блока нет; у остальных — сколько
 * компания потеряет на простое сверх лучшего варианта: «+ 160 000 ₽» (`downtime_vs_best`, считает backend).
 * Без рекомендации — сами потери и ставка за минуту задержки. Простоя нет — блока нет.
 */
function DowntimeAside({
  vr,
  extra,
  hasBest,
}: {
  vr: VehicleResult | null
  /** Потери сверх лучшего варианта; `null` — нет данных. */
  extra: number | null
  /** Есть рекомендация — показываются потери сверх неё. */
  hasBest: boolean
}) {
  const dt = vr?.downtime ?? null
  let value: string | null
  let hint: string
  let alarm: boolean
  if (hasBest) {
    value = isPresent(extra) ? formatRubDelta(extra) : null
    const less = isPresent(extra) && Math.round(extra) < 0
    hint = less ? 'меньше, чем у лучшего' : 'сверх лучшего варианта'
    alarm = isPresent(extra) && Math.round(extra) > 0
  } else {
    value = dt ? formatRub(dt.loss_rub) : null
    hint = dt && isPresent(dt.rate_rub_per_min) ? `+${formatRubPerMin(dt.rate_rub_per_min)} задержки` : dt ? 'ставка неизвестна' : 'за время доставки'
    alarm = dt !== null && isPresent(dt.loss_rub) && dt.loss_rub > 0
  }
  const missing = value === null || value === NO_DATA
  return (
    <div className={cn('grid min-w-0 border-l-2 px-2 py-1 text-right', alarm ? 'border-fail bg-fail-bg' : 'border-sep')}>
      <span className={cn('text-[11px] leading-[14px] font-[550]', alarm ? 'text-fail' : 'text-ink-3')}>Потери от простоя</span>
      <span
        className={cn(
          'text-[16px] leading-[22px] font-[650] whitespace-nowrap tabular-nums',
          missing ? 'font-[450] text-ink-3' : alarm ? 'text-fail' : 'text-ink-2',
        )}
      >
        {missing ? NO_DATA : value}
      </span>
      <span className={cn('text-[11px] leading-[14px] whitespace-nowrap tabular-nums', alarm ? 'text-fail/80' : 'text-ink-3')}>
        {hint}
      </span>
    </div>
  )
}

/** Разность словами; `null` — не показывать (нет данных или ноль в пределах округления). */
function diffText(diff: number | null | undefined, less: string, more: string): string | null {
  if (!isPresent(diff) || Math.round(diff) === 0) return null
  return diff < 0 ? `${less} на ${formatRub(-diff)}` : `${more} на ${formatRub(diff)}`
}

/**
 * Сравнение с автомобилем из `vs_car` (положительная разность — дороже / медленнее автомобиля): стоимость
 * доставки и время. Простой здесь не повторяется — он в блоке «Потери от простоя» (сверх лучшего варианта).
 */
function VsCar({ vr }: { vr: VehicleResult | null }) {
  const vs = vr?.vs_car
  if (!vs) return null
  const time = vs.time_diff_s
  const parts = [
    diffText(vs.cost_diff_rub, 'доставка дешевле', 'доставка дороже'),
    // Разность приходит неокруглённой: ноль в пределах допуска не показываем, меньше минуты — словами.
    isNonZeroDiff(time)
      ? `${time < 0 ? 'быстрее' : 'медленнее'} ${Math.round(Math.abs(time) / 60) === 0 ? 'меньше чем на минуту' : `на ${formatDuration(Math.abs(time))}`}`
      : null,
  ].filter((p): p is string => p !== null)
  if (parts.length === 0) return null
  return (
    <p className="text-[12px] leading-4 text-ink-2">
      <span className="text-ink-3">против автомобиля: </span>
      {parts.join(' · ')}
    </p>
  )
}

function CarAside({ vr, result, sources }: { vr: VehicleResult | null; result: CalculationResult | null; sources?: readonly Source[] | null }) {
  const road = result?.resolved.road_route
  if (!road || road.status !== 'ok') return null
  return (
    <span className="inline-flex items-center gap-1.5">
      по дороге {formatDistance(vr?.route_distance_m ?? road.distance_m)}
      <Prov value={road.provenance} sources={sources} />
    </span>
  )
}

function cardLabel(
  mode: Mode,
  vr: VehicleResult | null,
  recommended: boolean,
  loading: boolean,
  roadFailed: boolean,
  result: CalculationResult | null,
  fastest = false,
): string {
  const parts = [MODE_NAME[mode]]
  if (recommended) parts.push('лучший вариант: минимум затрат')
  if (fastest) parts.push('самая быстрая доставка')
  if (loading) parts.push('строим маршрут по дорогам')
  else if (roadFailed) parts.push('маршрут по дорогам не найден')
  else if (vr) {
    parts.push(vr.status === 'pass' ? 'проходит проверку модели' : vr.status === 'fail' ? 'не проходит проверку модели' : 'недостаточно данных')
    parts.push(`доставка ${formatDuration(vr.last_forward_delivery_s)}`)
    parts.push(`стоимость доставки ${formatRub(vr.cost_total_rub)}`)
    if (vr.downtime?.applies && !recommended) {
      parts.push(
        result?.recommendation.mode
          ? `потери от простоя сверх лучшего варианта ${formatRubDelta(result.downtime_vs_best[mode])}`
          : `потери от простоя ${formatRub(vr.downtime.loss_rub)}`,
      )
    }
  }
  return parts.join(', ')
}
