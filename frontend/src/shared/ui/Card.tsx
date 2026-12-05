import type { ComponentPropsWithRef, ElementType, ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

export type CardTone = 'default' | 'alert'

type CardProps<T extends ElementType> = {
  as?: T
  /** Выбранная: --blue-soft (градиент из макета) + контур --blue + кольцо --blue-ring. */
  selected?: boolean
  /** Можно нажать: наведение, фокус, курсор. */
  interactive?: boolean
  tone?: CardTone
  /** Затенить содержимое (идёт пересчёт): вёрстка не прыгает. */
  dimmed?: boolean
  className?: string
  children?: ReactNode
} & Omit<ComponentPropsWithRef<T>, 'as' | 'className' | 'children'>

/**
 * Вложенная карточка внутри стеклянной панели: --field, без собственного размытия (стекло в стекло не вкладывается).
 */
export function Card<T extends ElementType = 'div'>({
  as,
  selected,
  interactive,
  tone = 'default',
  dimmed,
  className,
  children,
  ...rest
}: CardProps<T>) {
  const Comp: ElementType = as ?? 'div'
  return (
    <Comp
      {...rest}
      data-selected={selected || undefined}
      className={cn(
        'grid gap-[7px] rounded-card border p-3 transition-[background,border-color,box-shadow,opacity] duration-(--dur-fast) ease-glass',
        tone === 'alert' ? 'border-alert-card-line bg-alert-card-bg' : 'border-field-line bg-field',
        interactive && 'cursor-pointer text-left focus-ring hover:border-(--glass-line) hover:bg-field-strong',
        selected && 'border-blue bg-(image:--selected-gradient) shadow-[0_0_0_3px_var(--blue-ring)] hover:border-blue',
        interactive && selected && 'focus-visible:shadow-[0_0_0_3px_var(--blue-ring),var(--focus-ring)]',
        dimmed && 'opacity-60',
        'aria-disabled:cursor-not-allowed aria-disabled:opacity-60',
        className,
      )}
    >
      {children}
    </Comp>
  )
}
