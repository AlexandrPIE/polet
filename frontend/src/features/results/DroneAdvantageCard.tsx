/**
 * Выгода дрона перед автомобилем и вертолётом (`CalculationResult.drone_advantage`): стоимость доставки и потери
 * от простоя — отдельными строками, без суммирования; время доставки — подписью.
 * Все разности считает backend (положительная — дрон дешевле / быстрее); здесь только слова и форматирование.
 */
import { Card, ModeIcon, ProvenanceTag, MODE_NAME } from '@/shared/ui'
import { cn } from '@/shared/lib/cn'
import { formatDuration, formatRub, isPresent, NO_DATA } from '@/shared/lib/format'
import { isNonZeroDiff, MODE_NAME_LOWER, type CalculationResult } from './labels'

type Advantage = CalculationResult['drone_advantage']
type Rival = 'car' | 'helicopter'
type DroneVs = NonNullable<Advantage[Rival]>

const RIVALS: Rival[] = ['car', 'helicopter']

/** Выгода словами: «дешевле на 157 385 ₽», «дороже на 2 100 ₽», «столько же», «Нет данных» (не ноль). */
export function savingText(saving: number | null | undefined, cheaper = 'дешевле', dearer = 'дороже'): string {
  if (!isPresent(saving)) return NO_DATA
  if (Math.round(saving) === 0) return 'столько же'
  return saving > 0 ? `${cheaper} на ${formatRub(saving)}` : `${dearer} на ${formatRub(-saving)}`
}

function timeText(v: DroneVs): string | null {
  const t = v.time_saving_s
  if (!isNonZeroDiff(t)) return null
  const by = Math.round(Math.abs(t) / 60) === 0 ? 'меньше чем на минуту' : `на ${formatDuration(Math.abs(t))}`
  return `${t > 0 ? 'быстрее' : 'медленнее'} ${by}`
}

/** Почему сравнения нет: не проходит проверку дрон или сравниваемый транспорт. */
function missingReason(result: CalculationResult, rival: Rival): string {
  if (result.vehicles.drone.status !== 'pass') return 'дрон не проходит проверку модели'
  return `${MODE_NAME_LOWER[rival]} не проходит проверку модели`
}

/**
 * Фраза для тоста и диктора — доставка и простой отдельно:
 * «Доставка дроном дороже автомобиля на 2 929 ₽; потери от простоя меньше на 160 000 ₽».
 */
export function droneAdvantageSummary(result: CalculationResult | null | undefined): string | null {
  const car = result?.drone_advantage.car
  if (!result || !car) return null
  const parts: string[] = []
  const cost = car.cost_saving_rub
  if (isPresent(cost) && Math.round(cost) !== 0) {
    parts.push(`Доставка дроном ${cost > 0 ? 'дешевле' : 'дороже'} автомобиля на ${formatRub(Math.abs(cost))}`)
  }
  const loss = car.downtime_saving_rub
  if (result.resolved.downtime_applies && isPresent(loss) && Math.round(loss) !== 0) {
    const text = `потери от простоя ${loss > 0 ? 'меньше' : 'больше'} на ${formatRub(Math.abs(loss))}`
    parts.push(parts.length ? text : text[0]!.toUpperCase() + text.slice(1))
  }
  return parts.length ? parts.join('; ') : null
}

export interface DroneAdvantageCardProps {
  result: CalculationResult | null
  /** Идёт пересчёт: числа затенены, вёрстка не прыгает. */
  pending?: boolean
}

function SavingRow({ label, saving, cheaper, dearer }: { label: string; saving: number | null; cheaper?: string; dearer?: string }) {
  const good = isPresent(saving) && Math.round(saving) > 0
  const bad = isPresent(saving) && Math.round(saving) < 0
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[13px] leading-[18px] text-ink-2">{label}</span>
      <b className={cn('text-[14px] leading-5 font-semibold tabular-nums', good ? 'text-ok' : bad ? 'text-risk' : 'font-[450] text-ink-3')}>
        {savingText(saving, cheaper, dearer)}
      </b>
    </div>
  )
}

export function DroneAdvantageCard({ result, pending }: DroneAdvantageCardProps) {
  if (!result) return null
  const applies = result.resolved.downtime_applies
  return (
    <Card as="section" aria-labelledby="drone-advantage-title" dimmed={pending} className="gap-2.5 border-blue/40 bg-blue-soft">
      <div className="flex items-center justify-between gap-3">
        <h3 id="drone-advantage-title" className="flex items-center gap-2 type-section text-ink">
          <ModeIcon mode="drone" chip size={14} />
          Выгода дрона
        </h3>
        <ProvenanceTag kind="synthetic" note="Разности по модели: стоимость доставки и потери от простоя — отдельно" />
      </div>
      <ul className="grid gap-2">
        {RIVALS.map((rival) => {
          const v = result.drone_advantage[rival]
          const time = v ? timeText(v) : null
          return (
            <li key={rival} className="grid gap-0.5 border-t border-sep pt-2 first:border-t-0 first:pt-0">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[13px] leading-[18px] font-semibold text-ink">против: {MODE_NAME[rival].toLowerCase()}</span>
                <span className="text-[12px] leading-4 text-ink-3">{v ? (time ?? 'время то же') : missingReason(result, rival)}</span>
              </div>
              {v ? (
                <>
                  <SavingRow label="Доставка" saving={v.cost_saving_rub} />
                  {applies ? <SavingRow label="Потери от простоя" saving={v.downtime_saving_rub} cheaper="меньше" dearer="больше" /> : null}
                </>
              ) : null}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
