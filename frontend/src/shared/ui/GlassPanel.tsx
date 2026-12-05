import type { ComponentPropsWithRef, ElementType, ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

/**
 * Стеклянный слой (DESIGN §5.1): фон --glass*, размытие, блик сверху, внешний контур и тень.
 * Плотность:
 *  - `thin`    — капсулы на карте (блок А/Б, HUD, управление, легенда): текст от 14 px полужирный;
 *  - `regular` — панели с текстом;
 *  - `strong`  — таблицы, листы, выпадающие списки.
 * Запасной непрозрачный вид (#EEF1F5) включается сам: `@supports not (backdrop-filter)` и
 * `prefers-reduced-transparency: reduce` (styles/global.css, класс `.glass`).
 * Стекло в стекло не вкладывается: внутри панели — `Card` и поля на `--field`.
 */
export type GlassDensity = 'thin' | 'regular' | 'strong'
export type GlassRadius = 'panel' | 'bar' | 'capsule' | 'card' | 'field' | 'pill' | 'none'

const radiusClass: Record<GlassRadius, string> = {
  panel: 'rounded-panel',
  bar: 'rounded-bar',
  capsule: 'rounded-capsule',
  card: 'rounded-card',
  field: 'rounded-field',
  pill: 'rounded-pill',
  none: '',
}

type GlassPanelProps<T extends ElementType> = {
  as?: T
  density?: GlassDensity
  radius?: GlassRadius
  /** Блик ярче при наведении (стеклянная карточка, по которой можно щёлкнуть). */
  interactive?: boolean
  className?: string
  children?: ReactNode
} & Omit<ComponentPropsWithRef<T>, 'as' | 'className' | 'children'>

export function GlassPanel<T extends ElementType = 'div'>({
  as,
  density = 'regular',
  radius = 'panel',
  interactive,
  className,
  children,
  ...rest
}: GlassPanelProps<T>) {
  const Comp: ElementType = as ?? 'div'
  return (
    <Comp
      {...rest}
      data-density={density}
      data-interactive={interactive ? '' : undefined}
      className={cn('glass', radiusClass[radius], className)}
    >
      {children}
    </Comp>
  )
}

// ── Устройство боковой панели: шапка, прокручиваемое тело, закреплённый низ ──

export function PanelHeader({
  eyebrow,
  title,
  aside,
  titleId,
  className,
}: {
  /** Подпись над заголовком: «Планирование доставки». */
  eyebrow?: ReactNode
  title: ReactNode
  /** Справа от заголовка: метка «модель», индикатор загрузки. */
  aside?: ReactNode
  titleId?: string
  className?: string
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        {eyebrow ? <div className="type-label">{eyebrow}</div> : null}
        <h2 id={titleId} className="type-panel-title text-ink">
          {title}
        </h2>
      </div>
      {aside ? <div className="flex shrink-0 items-center gap-2 pt-1">{aside}</div> : null}
    </div>
  )
}

/** Тело панели: вертикальный поток с шагом 10 px (как в макете), прокрутка по вертикали. */
export function PanelBody({ className, children, ...rest }: ComponentPropsWithRef<'div'>) {
  return (
    <div
      {...rest}
      className={cn('flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-4 pt-4 pb-4', className)}
    >
      {children}
    </div>
  )
}

/** Низ панели, всегда на виду: главная кнопка и текстовое действие под ней. */
export function PanelFooter({ className, children, ...rest }: ComponentPropsWithRef<'div'>) {
  return (
    <div {...rest} className={cn('grid gap-2 px-4 pt-3 pb-3.5', className)}>
      {children}
    </div>
  )
}

/** Разделитель внутри панели. */
export function Separator({ className }: { className?: string }) {
  return <div role="separator" className={cn('h-px shrink-0 bg-sep', className)} />
}

/** Заголовок секции: «Груз», «Обратная загрузка». */
export function SectionTitle({ children, hint, aside }: { children: ReactNode; hint?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <h3 className="type-section text-ink">{children}</h3>
        {hint ? <p className="type-hint">{hint}</p> : null}
      </div>
      {aside}
    </div>
  )
}
