import { Tabs as RTabs } from 'radix-ui'
import type { ComponentPropsWithRef } from 'react'
import { cn } from '@/shared/lib/cn'

/**
 * Вкладки на Radix Tabs: стрелки переключают, роли tablist/tab/tabpanel.
 * `variant="text"` — строка вкладок, как в полосе «Детали расчёта»; `variant="segmented"` — как SegmentedControl.
 */
export type TabsVariant = 'text' | 'segmented'

export const Tabs = RTabs.Root

export function TabsList({
  variant = 'text',
  className,
  ...rest
}: ComponentPropsWithRef<typeof RTabs.List> & { variant?: TabsVariant }) {
  return (
    <RTabs.List
      {...rest}
      data-variant={variant}
      className={cn(
        'group/tabs flex min-w-0 items-center',
        variant === 'text' ? 'gap-1' : 'h-9 gap-0.5 rounded-[9px] bg-track p-0.5',
        className,
      )}
    />
  )
}

export function TabsTrigger({ className, ...rest }: ComponentPropsWithRef<typeof RTabs.Trigger>) {
  return (
    <RTabs.Trigger
      {...rest}
      className={cn(
        'relative inline-flex min-h-9 items-center justify-center gap-1.5 rounded-field px-2 text-[13px] leading-[18px] font-[550] whitespace-nowrap text-ink-2 outline-none',
        // Кольцо фокуса внутрь: полоса листа и дорожка сегментов обрезают внешнее кольцо.
        'focus-visible:shadow-[inset_0_0_0_2px_var(--focus),inset_0_0_0_4px_var(--white)]',
        'transition-[color,background,box-shadow] duration-(--dur-fast) ease-glass hover:text-ink',
        'data-[state=active]:text-blue',
        'disabled:cursor-not-allowed disabled:text-ink-4',
        // сегментный вид
        'group-data-[variant=segmented]/tabs:min-h-0 group-data-[variant=segmented]/tabs:flex-1 group-data-[variant=segmented]/tabs:rounded-[7px] group-data-[variant=segmented]/tabs:text-[12px]',
        'group-data-[variant=segmented]/tabs:data-[state=active]:bg-white group-data-[variant=segmented]/tabs:data-[state=active]:text-ink group-data-[variant=segmented]/tabs:data-[state=active]:shadow-lift',
        className,
      )}
    />
  )
}

export function TabsContent({ className, ...rest }: ComponentPropsWithRef<typeof RTabs.Content>) {
  return <RTabs.Content {...rest} className={cn('min-h-0 outline-none focus-visible:shadow-(--focus-ring)', className)} />
}
