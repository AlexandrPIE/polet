/**
 * Выгода дрона перед автомобилем и вертолётом с учётом простоя (`CalculationResult.drone_advantage`).
 * Все разности считает backend (положительная — дрон дешевле / быстрее); здесь только слова и форматирование.
 * Главная строка — итог с простоем; время доставки и стоимость перевозки — второстепенные.
 */
import { Card, ModeIcon, ProvenanceTag, MODE_NAME } from '@/shared/ui'
import { cn } from '@/shared/lib/cn'
import { formatDuration, formatRub, isPresent, NO_DATA } from '@/shared/lib/format'
import { isNonZeroDiff, MODE_NAME_LOWER, type CalculationResult } from './labels'

type Advantage = CalculationResult['drone_advantage']
type Rival = 'car' | 'helicopter'
type DroneVs = NonNullable<Advantage[Rival]>

const RIVALS: Rival[] = ['car', 'helicopter']

/** Итог с простоем одной фразой: «дешевле на 157 385 ₽», «дороже на 2 100 ₽», «столько же». */
export function totalSavingText(v: DroneVs): string {
  const s = v.total_saving_rub
  if (!isPresent(s)) return NO_DATA
  if (Math.round(s) === 0) return 'столько же'
  return s > 0 ? `дешевле на ${formatRub(s)}` : `дороже на ${formatRub(-s)}`
}

function timeText(v: DroneVs): string | null {
  const t = v.time_saving_s
  if (!isNonZeroDiff(t)) return null
  const by = Math.round(Math.abs(t) / 60) === 0 ? 'меньше чем на минуту' : `на ${formatDuration(Math.abs(t))}`
  return `${t > 0 ? 'быстрее' : 'медленнее'} ${by}`
}

function costText(v: DroneVs): string | null {
  const c = v.cost_saving_rub
  if (!isPresent(c) || Math.round(c) === 0) return null
  return c > 0 ? `перевозка дешевле на ${formatRub(c)}` : `перевозка дороже на ${formatRub(-c)}`
}

/** Почему сравнения нет: не проходит проверку дрон или сравниваемый транспорт. */
function missingReason(result: CalculationResult, rival: Rival): string {
  if (result.vehicles.drone.status !== 'pass') return 'дрон не проходит проверку модели'
  return `${MODE_NAME_LOWER[rival]} не проходит проверку модели`
}

/** Одна фраза для тоста и диктора: «Дрон дешевле автомобиля на 157 385 ₽ с учётом простоя». */
export function droneAdvantageSummary(result: CalculationResult | null | undefined): string | null {
  const car = result?.drone_advantage.car
  if (!result || !car || !isPresent(car.total_saving_rub) || Math.round(car.total_saving_rub) === 0) return null
  const s = car.total_saving_rub
  return s > 0
    ? `Дрон дешевле автомобиля на ${formatRub(s)} с учётом простоя`
    : `Дрон дороже автомобиля на ${formatRub(-s)} с учётом простоя`
}

export interface DroneAdvantageCardProps {
  result: CalculationResult | null
  /** Идёт пересчёт: числа затенены, вёрстка не прыгает. */
  pending?: boolean
}

export function DroneAdvantageCard({ result, pending }: DroneAdvantageCardProps) {
  if (!result) return null
  return (
    <Card as="section" aria-labelledby="drone-advantage-title" dimmed={pending} className="gap-2.5 border-blue/40 bg-blue-soft">
      <div className="flex items-center justify-between gap-3">
        <h3 id="drone-advantage-title" className="flex items-center gap-2 type-section text-ink">
          <ModeIcon mode="drone" chip size={14} />
          Выгода дрона с учётом простоя
        </h3>
        <ProvenanceTag kind="synthetic" note="Разность итогов по модели: перевозка плюс потери от простоя" />
      </div>
      <ul className="grid gap-2">
        {RIVALS.map((rival) => {
          const v = result.drone_advantage[rival]
          const total = v ? totalSavingText(v) : null
          const good = v && isPresent(v.total_saving_rub) && Math.round(v.total_saving_rub) > 0
          const bad = v && isPresent(v.total_saving_rub) && Math.round(v.total_saving_rub) < 0
          const extra = v ? [timeText(v), costText(v)].filter(Boolean) : []
          return (
            <li key={rival} className="grid gap-0.5 border-t border-sep pt-2 first:border-t-0 first:pt-0">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] leading-[18px] text-ink-2">vs {MODE_NAME[rival].toLowerCase()}</span>
                {v ? (
                  <b
                    className={cn(
                      'type-card-number tabular-nums',
                      good ? 'text-ok' : bad ? 'text-risk' : 'font-[450] text-ink-3',
                    )}
                  >
                    {total}
                  </b>
                ) : (
                  <span className="text-[13px] leading-[18px] text-ink-3">нет сравнения</span>
                )}
              </div>
              <span className="text-[12px] leading-4 text-ink-3">
                {v ? (extra.length > 0 ? extra.join(', ') : 'время и перевозка — без разницы') : missingReason(result, rival)}
              </span>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
