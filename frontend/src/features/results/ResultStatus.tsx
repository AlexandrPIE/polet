/**
 * Строка над карточками (DESIGN §3.1): «Предварительный расчёт» · «Расчёт выполнен · формула 1.0.0» ·
 * «Есть несохранённые изменения» и «Сохранить». Индикатор пересчёта появляется через 400 мс (DESIGN §7).
 * Время сохранения не показывается: оно по часам компьютера и рядом с часами сценария читалось бы как модельное.
 */
import { LoaderCircle } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui'

export type ResultState = 'preview' | 'saved' | 'dirty' | 'empty'

export interface ResultStatusProps {
  state: ResultState
  formulaVersion?: string | null
  /** Принимается для совместимости, не показывается (см. описание модуля). */
  calculatedAt?: string | null
  pending?: boolean
  onSave?: () => void
  saving?: boolean
  /** Свой текст вместо стандартного (например, «Предпросмотр плана»). */
  children?: ReactNode
  className?: string
}

/** Пересчёт идёт дольше 400 мс. */
export function useDelayedFlag(flag: boolean, delayMs = 400): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!flag) {
      setShown(false)
      return
    }
    const t = window.setTimeout(() => setShown(true), delayMs)
    return () => window.clearTimeout(t)
  }, [flag, delayMs])
  return shown
}

export function ResultStatus({ state, formulaVersion, pending, onSave, saving, children, className }: ResultStatusProps) {
  const slow = useDelayedFlag(Boolean(pending))
  // Расчёта нет и он не идёт — пустое состояние показывает карточка ниже, строка статуса её не дублирует.
  if (state === 'empty' && !pending && !children) return null
  let text: ReactNode = children
  if (!text) {
    if (state === 'saved') text = `Расчёт выполнен · формула ${formulaVersion ?? 'нет данных'}`
    else if (state === 'dirty') text = 'Есть несохранённые изменения'
    else if (state === 'preview') text = 'Предварительный расчёт'
    else text = 'Расчёта пока нет'
  }
  return (
    <div className={cn('flex min-h-9 items-center justify-between gap-2', className)}>
      <span className="flex min-w-0 items-center gap-1.5 type-secondary text-ink-2">
        <span
          aria-hidden
          className={cn('size-2 shrink-0 rounded-pill', state === 'saved' ? 'bg-ok-dot' : state === 'dirty' ? 'bg-risk' : 'bg-ink-4')}
        />
        <span className="truncate">{text}</span>
        {slow ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-ink-3" role="status">
            <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
            считаем…
          </span>
        ) : null}
      </span>
      {state === 'dirty' && onSave ? (
        <Button size="m" variant="secondary" onClick={onSave} loading={saving}>
          Сохранить
        </Button>
      ) : null}
    </div>
  )
}
