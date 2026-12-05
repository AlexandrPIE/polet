/**
 * Лента расписания (DESIGN §3.1 «Расписание»): строка на транспорт (или вариант плана), фазы — отрезками
 * в общей шкале, границы циклов — засечками, вертикальная линия срока. Наведение или фокус на фазе —
 * название, начало, конец, длительность.
 *
 * Все моменты — из `cycles[].phases` результата (секунды от момента планирования). Положение отрезка на
 * ленте — только вёрстка (доля ширины). Подписи — минуты от старта или, если задан `startAt`, время часов
 * (`formatClockAt`, ARCHITECTURE §4).
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/shared/lib/cn'
import { formatClockAt, formatDuration, isPresent } from '@/shared/lib/format'
import { MODE_NAME, ModeIcon, StatusChip, Tooltip, type CheckStatus, type Mode } from '@/shared/ui'
import { MODES, PHASE_LABEL, type CalculationResult, type Cycle, type PhaseKind } from './labels'

export interface ScheduleRow {
  key: string
  label: string
  mode: Mode
  status: CheckStatus
  /** `null` — расписания нет (транспорт не проходит проверку). */
  cycles: Cycle[] | null
  /** Пояснение вместо ленты, если расписания нет. */
  note?: string | null
}

export interface ScheduleTimelineProps {
  rows: readonly ScheduleRow[]
  /** Срок прямого груза, секунды от старта (`resolved.forward.deadline_s`). */
  deadlineS?: number | null
  /** Старт плана (ISO +09:00): подписи — время часов. Нет — минуты от момента расчёта. */
  startAt?: string | null
  /** Подсвеченная строка (выбранный транспорт). */
  selectedKey?: string | null
  className?: string
}

/** Строки ленты из результата свободного расчёта: по одной на вид транспорта. */
export function scheduleRowsFromResult(result: CalculationResult): ScheduleRow[] {
  return MODES.map((mode) => {
    const vr = result.vehicles[mode]
    return {
      key: mode,
      label: MODE_NAME[mode],
      mode,
      status: vr.status,
      cycles: vr.cycles,
      note: vr.status === 'pass' ? null : 'Расписания нет: транспорт не проходит проверку модели или данных недостаточно',
    }
  })
}

const PHASE_CLASS: Record<PhaseKind, string> = {
  prep: 'bg-gray-300',
  wait_forward: 'bg-risk-bg border border-risk-line',
  outbound: 'bg-ink-2',
  unload: 'bg-ink-4',
  site_charge: 'bg-gray-200 border border-gray-300',
  wait_return: 'bg-risk-bg border border-risk-line',
  load: 'bg-ink-4',
  inbound: 'bg-ink-2',
  handover: 'bg-ink-4',
  service: 'bg-gray-300',
}

const LEGEND: { label: string; className: string }[] = [
  { label: 'путь', className: PHASE_CLASS.outbound },
  { label: 'передача, погрузка', className: PHASE_CLASS.unload },
  { label: 'подготовка, обслуживание', className: PHASE_CLASS.prep },
  { label: 'ожидание', className: PHASE_CLASS.wait_return },
  { label: 'зарядка на площадке', className: PHASE_CLASS.site_charge },
]

const STEPS_MIN = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 720, 1440]

/** Шаг засечек шкалы: подписи не теснее ~72 px (на узком листе — меньше делений). */
function tickStep(maxS: number, widthPx: number): number {
  const maxMin = maxS / 60
  const most = Math.max(2, Math.min(8, Math.floor(widthPx / 72)))
  return (STEPS_MIN.find((s) => maxMin / s <= most) ?? 2880) * 60
}

/** Ширина элемента; до первого измерения — `fallback`. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth || fallback)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || fallback))
    ro.observe(el)
    return () => ro.disconnect()
  }, [fallback])
  return [ref, width] as const
}

export function ScheduleTimeline({ rows, deadlineS, startAt, selectedKey, className }: ScheduleTimelineProps) {
  const ends = rows.flatMap((r) => (r.cycles ?? []).flatMap((c) => c.phases.map((p) => p.end_s)))
  const maxS = Math.max(1, ...ends, isPresent(deadlineS) && deadlineS > 0 ? deadlineS : 0)
  const [scaleRef, scaleWidth] = useWidth<HTMLDivElement>(480)
  const step = tickStep(maxS, scaleWidth)
  const ticks: number[] = []
  for (let t = 0; t <= maxS; t += step) ticks.push(t)
  const pct = (s: number) => `${Math.min(100, Math.max(0, (s / maxS) * 100))}%`
  const at = (s: number) => (startAt ? formatClockAt(startAt, s) : formatDuration(s))

  return (
    <div className={cn('grid gap-2', className)}>
      <div className="grid grid-cols-[132px_1fr] gap-x-3">
        <span />
        <div ref={scaleRef} className="relative h-4 text-[11px] leading-4 text-ink-3 tabular-nums" aria-hidden>
          {ticks.map((t) => (
            <span
              key={t}
              className={cn('absolute whitespace-nowrap', t === 0 ? '' : t / maxS > 0.92 ? '-translate-x-full' : '-translate-x-1/2')}
              style={{ left: pct(t) }}
            >
              {at(t)}
            </span>
          ))}
        </div>
      </div>

      <ul className="grid gap-2" aria-label="Расписание по видам транспорта">
        {rows.map((row) => (
          <li
            key={row.key}
            className={cn('grid grid-cols-[132px_1fr] items-center gap-x-3 rounded-field py-1', row.key === selectedKey && 'bg-blue-soft')}
          >
            <div className="flex min-w-0 items-center gap-1.5 pl-1">
              <ModeIcon mode={row.mode} size={16} className="shrink-0 text-ink-2" />
              <span className="truncate text-[13px] leading-[18px] font-semibold text-ink">{row.label}</span>
              {row.status !== 'pass' ? <StatusChip status={row.status} short className="scale-90" /> : null}
            </div>
            <div className="relative h-7">
              {/* засечки шкалы */}
              {ticks.map((t) => (
                <span key={t} aria-hidden className="absolute top-0 bottom-0 w-px bg-sep" style={{ left: pct(t) }} />
              ))}
              {row.cycles && row.cycles.length > 0 ? (
                <ul aria-label={`${row.label}: фазы`} className="contents">
                  {row.cycles.flatMap((c) =>
                    c.phases.map((p, i) => {
                      const text = `${PHASE_LABEL[p.kind]}${row.cycles!.length > 1 ? ` · цикл ${c.index}` : ''}: ${at(p.start_s)} – ${at(p.end_s)}, ${formatDuration(p.end_s - p.start_s)}`
                      const movement = p.kind === 'outbound' || p.kind === 'inbound'
                      return (
                        <li key={`${c.index}-${i}`} className="contents">
                          <Tooltip content={text}>
                            <span
                              tabIndex={0}
                              role="img"
                              aria-label={text}
                              className={cn(
                                'absolute top-1.5 bottom-1.5 min-w-[2px] rounded-[3px] focus-ring',
                                PHASE_CLASS[p.kind],
                                movement && row.key === selectedKey && 'bg-blue',
                              )}
                              style={{ left: pct(p.start_s), width: pct(p.end_s - p.start_s) }}
                            />
                          </Tooltip>
                        </li>
                      )
                    }),
                  )}
                  {/* границы циклов */}
                  {row.cycles.length > 1
                    ? row.cycles.slice(0, -1).map((c) => (
                        <li key={`b-${c.index}`} aria-hidden className="absolute -top-0.5 -bottom-0.5 w-0.5 rounded bg-ink" style={{ left: pct(c.end_s) }} />
                      ))
                    : null}
                </ul>
              ) : (
                <span className="absolute inset-y-0 left-0 flex items-center type-hint">{row.note ?? 'Расписания нет'}</span>
              )}
              {isPresent(deadlineS) && deadlineS > 0 ? (
                <span aria-hidden className="absolute -top-1 -bottom-1 w-0 border-l-2 border-dashed border-ink" style={{ left: pct(deadlineS) }} />
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pl-[144px] text-[12px] leading-4 text-ink-2">
        {LEGEND.map((l) => (
          <span key={l.label} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn('inline-block h-2.5 w-4 rounded-[3px]', l.className)} />
            {l.label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-3 w-0.5 rounded bg-ink" />
          граница цикла
        </span>
        {isPresent(deadlineS) && deadlineS > 0 ? (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="inline-block h-3 w-0 border-l-2 border-dashed border-ink" />
            срок прямого груза · {at(deadlineS)}
          </span>
        ) : null}
      </div>
    </div>
  )
}
