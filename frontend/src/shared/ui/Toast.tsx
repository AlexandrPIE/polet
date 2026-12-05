import { CircleCheck, CircleExclamationPoint, Info, X } from 'lucide-react'
import { Toast as RToast } from 'radix-ui'
import type { ReactNode } from 'react'
import { create } from 'zustand'
import { cn } from '@/shared/lib/cn'

export type ToastTone = 'ok' | 'fail' | 'info'

interface ToastItem {
  id: number
  title: ReactNode
  description?: ReactNode
  tone: ToastTone
  duration: number
}

interface ToastStore {
  items: ToastItem[]
  push: (t: Omit<ToastItem, 'id'>) => number
  dismiss: (id: number) => void
}

let seq = 0

const useToasts = create<ToastStore>()((set) => ({
  items: [],
  push: (t) => {
    const id = ++seq
    set((s) => ({ items: [...s.items.slice(-2), { ...t, id }] }))
    return id
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}))

/** Показать тост: `toast({ title: 'Заявка сохранена' })` — 3 с по умолчанию (DESIGN §7). */
export function toast(t: { title: ReactNode; description?: ReactNode; tone?: ToastTone; duration?: number }): number {
  return useToasts.getState().push({ tone: 'ok', duration: 3000, ...t })
}

const ICON = { ok: CircleCheck, fail: CircleExclamationPoint, info: Info } as const
const ICON_CLASS = { ok: 'text-ok', fail: 'text-fail', info: 'text-blue' } as const

/** Провайдер и область тостов. Рендерится один раз в корне (app/providers.tsx). */
export function Toaster({ children }: { children?: ReactNode }) {
  const items = useToasts((s) => s.items)
  const dismiss = useToasts((s) => s.dismiss)
  return (
    <RToast.Provider swipeDirection="right" label="Уведомления">
      {children}
      {items.map((t) => {
        const Icon = ICON[t.tone]
        return (
          <RToast.Root
            key={t.id}
            duration={t.duration}
            type={t.tone === 'fail' ? 'foreground' : 'background'}
            onOpenChange={(open) => {
              if (!open) dismiss(t.id)
            }}
            data-density="strong"
            className={cn(
              'glass flex items-start gap-2.5 rounded-card px-3.5 py-3',
              'data-[state=open]:animate-[polet-fade-in_var(--dur)_var(--ease)]',
              'data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x) data-[swipe=end]:translate-x-(--radix-toast-swipe-end-x)',
            )}
          >
            <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', ICON_CLASS[t.tone])} />
            <div className="min-w-0 flex-1">
              <RToast.Title className="text-[14px] leading-5 font-semibold text-ink">{t.title}</RToast.Title>
              {t.description ? <RToast.Description className="type-secondary text-ink-2">{t.description}</RToast.Description> : null}
            </div>
            <RToast.Close aria-label="Закрыть" className="-m-1 grid size-7 place-items-center rounded-field text-ink-3 hover:bg-hover focus-ring">
              <X aria-hidden className="size-4" />
            </RToast.Close>
          </RToast.Root>
        )
      })}
      <RToast.Viewport className="fixed top-[76px] right-3 z-[60] flex w-[360px] max-w-[calc(100vw-24px)] flex-col gap-2 outline-none" />
    </RToast.Provider>
  )
}
