import { ChevronUp, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useId, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { IconButton } from './Button'
import { GlassPanel } from './GlassPanel'

// ── Боковой лист ─────────────────────────────────────────────────────────

export interface SideSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  side?: 'left' | 'right'
  /** Ширина, px. По умолчанию 420. */
  width?: number
  footer?: ReactNode
  children: ReactNode
}

/**
 * Боковой лист из плотного стекла поверх интерфейса («Тарифы и параметры транспорта»).
 * Radix Dialog: фокус заперт внутри, Escape и «Закрыть» закрывают, фокус возвращается на кнопку-открыватель.
 */
export function SideSheet({ open, onOpenChange, title, description, side = 'right', width = 420, footer, children }: SideSheetProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-scrim data-[state=open]:animate-[polet-fade-in_var(--dur)_var(--ease)]" />
        <Dialog.Content
          // Без описания — явно без aria-describedby (иначе Radix предупреждает); с описанием Radix связывает его сам.
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'fixed top-3 bottom-3 z-50 flex max-w-[calc(100vw-24px)] flex-col outline-none',
            side === 'right' ? 'right-3' : 'left-3',
            'data-[state=open]:animate-[polet-fade-up_var(--dur)_var(--ease)]',
          )}
          style={{ width }}
        >
          <GlassPanel density="strong" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-2">
              <div className="min-w-0">
                <Dialog.Title className="type-panel-title text-ink">{title}</Dialog.Title>
                {description ? <Dialog.Description className="type-secondary text-ink-2">{description}</Dialog.Description> : null}
              </div>
              <Dialog.Close asChild>
                <IconButton label="Закрыть" tooltip={false} className="-mt-1 -mr-1">
                  <X aria-hidden className="size-5" />
                </IconButton>
              </Dialog.Close>
            </div>
            <div className="relative flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-4 pb-4">{children}</div>
            {footer ? <div className="grid gap-2 border-t border-sep px-4 pt-3 pb-3.5">{footer}</div> : null}
          </GlassPanel>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

// ── Нижний лист ──────────────────────────────────────────────────────────

export interface BottomSheetProps {
  /** «Детали расчёта». */
  title: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Содержимое полосы рядом с заголовком — обычно `<TabsList>`; щелчок по вкладке может открыть лист. */
  bar?: ReactNode
  children: ReactNode
  className?: string
}

/**
 * Нижний лист над свободной областью карты (DESIGN §3.1). Свёрнутый — полоса 42 px с заголовком
 * и вкладками; развёрнутый — до 60 % высоты свободной области. Кладётся в слот `bottom` оболочки.
 * Весь лист оборачивайте в `<Tabs>`, если в полосе вкладки.
 */
export function BottomSheet({ title, open, onOpenChange, bar, children, className }: BottomSheetProps) {
  const id = useId()
  return (
    <GlassPanel
      as="section"
      aria-labelledby={`${id}-t`}
      density="strong"
      radius="card"
      className={cn('flex max-h-full min-h-0 flex-col overflow-hidden', className)}
    >
      <div className="flex h-10 shrink-0 items-center gap-3 pr-1 pl-3.5">
        <h2 id={`${id}-t`} className="shrink-0 text-[13px] leading-[18px] font-[650] text-ink">
          {title}
        </h2>
        <div className="flex min-w-0 flex-1 items-center overflow-x-auto">{bar}</div>
        <IconButton
          label={open ? 'Свернуть' : 'Развернуть'}
          aria-expanded={open}
          aria-controls={`${id}-b`}
          onClick={() => onOpenChange(!open)}
          tooltip={false}
          className="text-ink-3"
        >
          <ChevronUp aria-hidden className={cn('size-4 transition-transform duration-(--dur) ease-glass', open && 'rotate-180')} />
        </IconButton>
      </div>
      <div
        id={`${id}-b`}
        hidden={!open}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-sep px-3.5 py-3"
      >
        {children}
      </div>
    </GlassPanel>
  )
}
