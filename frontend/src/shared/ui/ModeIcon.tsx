import { cn } from '@/shared/lib/cn'
import { CarIcon, DroneIcon, HelicopterIcon } from './icons'

/** Вид транспорта — `Mode` из контракта API. */
export type Mode = 'drone' | 'car' | 'helicopter'

export const MODE_NAME: Record<Mode, string> = { drone: 'Дрон', car: 'Автомобиль', helicopter: 'Вертолёт' }

const ICON = { drone: DroneIcon, car: CarIcon, helicopter: HelicopterIcon } as const
const CHIP = {
  drone: 'bg-mode-drone-chip text-mode-drone-ink',
  car: 'bg-mode-car-chip text-mode-car-ink',
  helicopter: 'bg-mode-heli-chip text-mode-heli-ink',
} as const

/**
 * Значок транспорта. `chip` — на плотной подложке 26 px, как в карточках макета
 * (оттенок различает вид, но всегда дублируется значком и подписью).
 */
export function ModeIcon({ mode, chip = false, size, className }: { mode: Mode; chip?: boolean; size?: number; className?: string }) {
  const Icon = ICON[mode]
  if (!chip) return <Icon size={size ?? 18} className={className} />
  return (
    <span className={cn('grid size-[26px] shrink-0 place-items-center rounded-[8px]', CHIP[mode], className)}>
      <Icon size={size ?? 17} />
    </span>
  )
}
