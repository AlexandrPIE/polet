import { Tooltip as RTooltip } from 'radix-ui'
import type { ReactElement, ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

/** Корневой провайдер подсказок (app/providers.tsx). */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <RTooltip.Provider delayDuration={350} skipDelayDuration={200}>
      {children}
    </RTooltip.Provider>
  )
}

export interface TooltipProps {
  content: ReactNode
  /** Один элемент, принимающий ref и обработчики (кнопка, ссылка, span с tabIndex). */
  children: ReactElement
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  /** Отключить подсказку, не меняя разметку. */
  disabled?: boolean
  className?: string
}

/**
 * Подсказка на плотном стекле. Открывается наведением и фокусом с клавиатуры, закрывается Escape.
 * Важный текст в подсказку не прячем: подсказка дополняет видимую подпись или `aria-label`.
 */
export function Tooltip({ content, children, side = 'top', align = 'center', disabled, className }: TooltipProps) {
  if (disabled || content == null || content === '') return children
  return (
    <RTooltip.Root>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className={cn(
            'glass z-50 max-w-72 rounded-field px-2.5 py-1.5 text-[13px] leading-[18px] text-ink',
            'data-[state=delayed-open]:animate-[polet-fade-in_var(--dur-fast)_var(--ease)]',
            className,
          )}
          data-density="strong"
        >
          {content}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  )
}
