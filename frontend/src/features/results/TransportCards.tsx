/**
 * Три карточки транспорта — радиогруппа (DESIGN §3.1 п. 1, §6, §8). Выбранная определяет маршрут на карте
 * и карточку простоя. Данные — только свойствами: карточки переиспользует план рейса (T3E).
 *
 * В карточке: значок, название, метка «Минимум затрат», статус; причина, если не проходит; время доставки
 * последней части прямого груза и стоимость перевозки; итог с простоем и сравнение с автомобилем из `vs_car`.
 * Все числа — из результата; `null` — «Нет данных».
 */
import { RotateCw } from 'lucide-react'
import { useRef, type KeyboardEvent } from 'react'
import { cn } from '@/shared/lib/cn'
import { formatDistance, formatDuration, formatRub, isPresent, NO_DATA } from '@/shared/lib/format'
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
  className,
}: TransportCardsProps) {
  const refs = useRef<Partial<Record<Mode, HTMLDivElement | null>>>({})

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
}) {
  const recommended = result?.recommendation.mode === mode
  const roadLoading = mode === 'car' && carRoad?.status === 'loading'
  const roadFail = mode === 'car' ? roadFinding(vr) : null
  const roadFailed = mode === 'car' && !roadLoading && (roadFail !== null || carRoad?.status === 'failed')
  const reason = vr && vr.status !== 'pass' && !roadFailed ? primaryReason(vr) : null
  const reasonsCount = vr ? vr.findings.filter((f) => f.severity === 'fail' || f.severity === 'insufficient').length : 0
  const downtimeApplies = vr?.downtime?.applies ?? result?.resolved.downtime_applies ?? true

  return (
    <Card selected={selected} dimmed={pending && vr !== null} className="gap-1.5 p-0" onClick={onSelect}>
      <div
        ref={radioRef}
        role="radio"
        aria-checked={selected}
        tabIndex={selected ? 0 : -1}
        onKeyDown={onKeyDown}
        aria-label={cardLabel(mode, vr, recommended, roadLoading, roadFailed)}
        className="grid cursor-pointer gap-1.5 rounded-card px-3 pt-3 pb-2 outline-none focus-visible:shadow-(--focus-ring)"
      >
        {/* строка 1: значок, название, метка, статус */}
        <div className="flex items-center gap-2">
          <ModeIcon mode={mode} chip />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-[15px] leading-5 font-semibold text-ink">{MODE_NAME[mode]}</span>
            {recommended ? (
              <span className="rounded-[5px] bg-blue-soft px-1.5 text-[11px] leading-[17px] font-semibold text-blue">Минимум затрат</span>
            ) : null}
          </span>
          {roadLoading ? (
            <Skeleton className="h-[22px] w-[86px]" rounded="pill" />
          ) : vr ? (
            <span aria-hidden>
              <StatusChip status={vr.status} short />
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
            {/* строка 3: доставка · перевозка */}
            <div className="flex flex-wrap gap-x-3.5 gap-y-0.5 text-[13px] leading-[18px] text-ink-2">
              <span>
                {timeLabel} <Value text={vr ? formatDuration(vr.last_forward_delivery_s) : null} />
              </span>
              <span>
                перевозка <Value text={vr ? formatRub(vr.cost_total_rub) : null} />
              </span>
            </div>
          </>
        )}

        {/* строка 4: итог с простоем и сравнение */}
        {roadLoading ? null : (
          <div className="flex items-end justify-between gap-3">
            <div className="grid min-w-0">
              <span className="type-hint">{downtimeApplies ? 'Итого с простоем' : 'Итого'}</span>
              <span
                className={cn(
                  'text-[20px] leading-[26px] font-[650] tabular-nums',
                  vr && isPresent(vr.total_with_downtime_rub) ? 'text-ink' : 'text-[15px] leading-[26px] font-[450] text-ink-3',
                )}
              >
                {vr ? formatRub(vr.total_with_downtime_rub) : NO_DATA}
              </span>
            </div>
            <div className="min-w-0 pb-0.5 text-right text-[12px] leading-4 text-ink-2">
              {mode === 'car' ? <CarAside vr={vr} result={result} sources={sources} /> : <VsCar vr={vr} />}
            </div>
          </div>
        )}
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

function Value({ text }: { text: string | null }) {
  const missing = text === null || text === NO_DATA
  return <b className={cn('font-semibold tabular-nums', missing ? 'font-[450] text-ink-3' : 'text-ink')}>{missing ? NO_DATA : text}</b>
}

/**
 * Сравнение с автомобилем из `vs_car` (положительная разность — дороже / медленнее автомобиля).
 * Главная строка — по итогу с простоем (`total_diff_rub`); время и стоимость перевозки — второстепенные.
 * Без простоя итог равен перевозке — строка о перевозке не дублируется.
 */
function VsCar({ vr }: { vr: VehicleResult | null }) {
  const total = vr?.vs_car?.total_diff_rub
  const time = vr?.vs_car?.time_diff_s
  const cost = vr?.vs_car?.cost_diff_rub
  const downtimeApplies = vr?.downtime?.applies ?? true
  const parts: string[] = []
  if (isPresent(total) && Math.round(total) !== 0) {
    parts.push(total < 0 ? `на ${formatRub(-total)} дешевле автомобиля` : `на ${formatRub(total)} дороже автомобиля`)
  }
  // Разность приходит неокруглённой: ноль в пределах допуска не показываем, меньше минуты — словами.
  if (isNonZeroDiff(time)) {
    const by = Math.round(Math.abs(time) / 60) === 0 ? 'меньше чем на минуту' : `на ${formatDuration(Math.abs(time))}`
    parts.push(`${by} ${time < 0 ? 'быстрее' : 'медленнее'}`)
  }
  const totalShown = parts.length > 0 && isPresent(total) && Math.round(total) !== 0
  const costDuplicatesTotal = !downtimeApplies && totalShown
  if (isPresent(cost) && Math.round(cost) !== 0 && !costDuplicatesTotal) {
    parts.push(cost < 0 ? `перевозка на ${formatRub(-cost)} дешевле` : `перевозка на ${formatRub(cost)} дороже`)
  }
  if (parts.length === 0) return null
  // Карточка вмещает две строки сравнения: итог и время; без итога — время и перевозка.
  return (
    <span>
      {parts.slice(0, 2).map((p, i) => (
        <span key={i} className={cn('block', i === 0 && totalShown ? 'font-semibold text-ink' : 'text-ink-2')}>
          {p}
        </span>
      ))}
    </span>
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

function cardLabel(mode: Mode, vr: VehicleResult | null, recommended: boolean, loading: boolean, roadFailed: boolean): string {
  const parts = [MODE_NAME[mode]]
  if (recommended) parts.push('минимум затрат')
  if (loading) parts.push('строим маршрут по дорогам')
  else if (roadFailed) parts.push('маршрут по дорогам не найден')
  else if (vr) {
    parts.push(vr.status === 'pass' ? 'проходит проверку модели' : vr.status === 'fail' ? 'не проходит проверку модели' : 'недостаточно данных')
    parts.push(`доставка ${formatDuration(vr.last_forward_delivery_s)}`)
    parts.push(`итого ${formatRub(vr.total_with_downtime_rub)}`)
  }
  return parts.join(', ')
}
