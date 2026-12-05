import { LoaderCircle } from 'lucide-react'
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { Link, type LinkProps } from 'react-router'
import { cn } from '@/shared/lib/cn'
import { Tooltip } from './Tooltip'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'm' | 'l'

const base =
  'relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap select-none ' +
  'transition-[background,box-shadow,color,border-color,opacity] duration-(--dur-fast) ease-glass ' +
  'focus-ring disabled:cursor-not-allowed aria-disabled:cursor-not-allowed'

const variants: Record<ButtonVariant, string> = {
  // Холодный тёмно-синий, белый текст, синее свечение --blue-glow (DESIGN §6, версия 3)
  primary:
    'border-0 text-white bg-linear-to-b from-(--primary-from) to-(--primary-to) ' +
    'shadow-[var(--blue-glow),var(--primary-highlight)] ' +
    'hover:from-(--blue-deep-hover) hover:to-(--blue-deep-hover) ' +
    'active:shadow-(--primary-highlight) ' +
    'disabled:from-(--track-strong) disabled:to-(--track-strong) disabled:text-ink-3 disabled:shadow-none',
  secondary:
    'border border-field-line bg-field text-ink hover:bg-field-strong hover:border-(--glass-line) ' +
    'disabled:bg-field disabled:text-ink-4 disabled:opacity-70',
  ghost: 'border border-transparent bg-transparent text-ink-2 hover:bg-hover hover:text-ink disabled:text-ink-4 disabled:bg-transparent',
  danger:
    'border border-fail-line bg-field text-fail hover:bg-fail-bg ' + 'disabled:text-ink-4 disabled:border-field-line disabled:bg-field',
}

const sizes: Record<ButtonSize, string> = {
  m: 'h-9 min-w-9 rounded-field px-3 text-[13px] leading-[18px] font-[550]',
  l: 'h-[46px] rounded-card px-5 text-[15px] leading-5 font-semibold',
}

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Идёт действие: кнопка недоступна, показывает индикатор, ширина не прыгает. */
  loading?: boolean
  icon?: ReactNode
  block?: boolean
}

export function Button({
  variant = 'secondary',
  size = 'm',
  loading = false,
  icon,
  block,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-variant={variant}
      className={cn(base, variants[variant], sizes[size], block && 'w-full', className)}
    >
      {loading ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  )
}

export interface ButtonLinkProps extends LinkProps {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: ReactNode
  block?: boolean
}

/** Переход на другой экран в виде кнопки: настоящая ссылка (Ctrl/⌘+щелчок, средняя кнопка мыши). */
export function ButtonLink({ variant = 'secondary', size = 'm', icon, block, className, children, ...rest }: ButtonLinkProps) {
  return (
    <Link {...rest} data-variant={variant} className={cn(base, variants[variant], sizes[size], block && 'w-full', className)}>
      {icon}
      {children}
    </Link>
  )
}

const textActionClass =
  'min-h-9 rounded-field px-2 text-[13px] leading-[18px] font-[550] text-ink-2 focus-ring ' +
  'hover:text-blue hover:underline underline-offset-2'

/** Текстовый переход: «К очереди». */
export function TextLink({ className, ...rest }: LinkProps) {
  return <Link {...rest} className={cn('inline-flex items-center justify-center', textActionClass, className)} />
}

/** Текстовое действие под главной кнопкой: «Сохранить черновик». */
export function TextButton({ className, type = 'button', ...rest }: ComponentPropsWithRef<'button'>) {
  return (
    <button
      {...rest}
      type={type}
      className={cn(
        'min-h-9 rounded-field px-2 text-[13px] leading-[18px] font-[550] text-ink-2 focus-ring',
        'hover:text-blue hover:underline underline-offset-2 disabled:text-ink-4 disabled:no-underline disabled:cursor-not-allowed',
        className,
      )}
    />
  )
}

export interface IconButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'aria-label'> {
  /** Обязательное имя для экранного диктора; показывается подсказкой. */
  label: string
  variant?: Exclude<ButtonVariant, 'primary'> | 'primary'
  size?: ButtonSize
  /** Нажатое состояние переключателя (aria-pressed). */
  pressed?: boolean
  /** Показывать подсказку с именем при наведении. По умолчанию — да. */
  tooltip?: boolean
}

export function IconButton({
  label,
  variant = 'ghost',
  size = 'm',
  pressed,
  tooltip = true,
  className,
  children,
  type = 'button',
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      {...rest}
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      className={cn(
        base,
        variants[variant],
        size === 'm' ? 'size-9 rounded-field' : 'size-[46px] rounded-card',
        pressed && 'bg-raised text-blue shadow-lift',
        className,
      )}
    >
      {children}
    </button>
  )
  return tooltip ? <Tooltip content={label}>{button}</Tooltip> : button
}
