/**
 * Согласие на опоздание перед подтверждением плана (DESIGN §3.7, ARCHITECTURE §15.6).
 * Radix AlertDialog: фокус заперт внутри и сначала стоит на безопасной кнопке «Вернуться»;
 * Escape закрывает; после закрытия фокус возвращается на «Подтвердить план».
 */
import { AlertDialog } from 'radix-ui'
import { Button, GlassPanel } from '@/shared/ui'

export interface LatenessDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** «Пробы нефти № 102 — опоздание 3 мин: срок 10:00, передача 10:03». */
  lines: readonly string[]
  busy?: boolean
  onAccept: () => void
}

export function LatenessDialog({ open, onOpenChange, lines, busy, onAccept }: LatenessDialogProps) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-40 bg-scrim data-[state=open]:animate-[polet-fade-in_var(--dur)_var(--ease)]" />
        <AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 w-[420px] max-w-[calc(100vw-24px)] -translate-x-1/2 -translate-y-1/2 outline-none data-[state=open]:animate-[polet-fade-up_var(--dur)_var(--ease)]">
          <GlassPanel density="strong" className="grid gap-3 p-5">
            <AlertDialog.Title className="type-panel-title text-ink">Подтвердить с опозданием?</AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="grid gap-2 text-[13px] leading-[18px] text-ink-2">
                <p>По расчёту модели план не укладывается в срок:</p>
                <ul className="grid gap-1.5">
                  {lines.map((line) => (
                    <li key={line} className="rounded-field border border-risk-line bg-field px-3 py-2 font-[550] text-ink">
                      {line}
                    </li>
                  ))}
                </ul>
                <p>Подтверждение закрепит заявки за планом с этим опозданием.</p>
              </div>
            </AlertDialog.Description>
            <div className="flex justify-end gap-2 pt-1">
              <AlertDialog.Cancel asChild>
                <Button variant="secondary">Вернуться</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button
                  variant="primary"
                  loading={busy}
                  onClick={(e) => {
                    // Диалог закрывает вызывающий после ответа сервера.
                    e.preventDefault()
                    onAccept()
                  }}
                >
                  Принять с опозданием
                </Button>
              </AlertDialog.Action>
            </div>
          </GlassPanel>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
