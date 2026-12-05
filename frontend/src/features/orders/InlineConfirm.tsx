/**
 * Подтверждение у места действия (удаление расчёта, сброс демо-данных, переход с несохранёнными изменениями).
 * Встраивается в карточку вместо строки действий: фокус переходит на безопасную кнопку «Отмена»,
 * Escape отменяет. Не диалог: стекло в стекло не вкладывается, контекст карточки остаётся на виду.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button, type ButtonVariant } from '@/shared/ui'

export interface InlineConfirmProps {
  /** Вопрос: «Удалить расчёт?». */
  title: ReactNode
  /** Последствия: «Расчёт и журнал его симуляции будут удалены. Отменить удаление нельзя». */
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  confirmVariant?: ButtonVariant
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function InlineConfirm({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Отмена',
  confirmVariant = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}: InlineConfirmProps) {
  const titleId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className="grid gap-2 rounded-field border border-field-line bg-field-strong p-2.5"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <p id={titleId} className="text-[13px] leading-[18px] font-semibold text-ink">
        {title}
      </p>
      {children ? <div className="type-secondary text-ink-2">{children}</div> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant={confirmVariant} loading={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button ref={cancelRef} variant="secondary" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </Button>
      </div>
    </div>
  )
}
