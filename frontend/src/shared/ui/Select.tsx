import { Check, ChevronDown } from 'lucide-react'
import { Select as RSelect } from 'radix-ui'
import type { ReactNode, Ref } from 'react'
import { cn } from '@/shared/lib/cn'
import { useFieldControl } from './Field'

export interface SelectOption<V extends string = string> {
  value: V
  label: string
  /** Вторая строка пункта: «грузоподъёмность 30 кг · дальность 40 км». */
  description?: ReactNode
  disabled?: boolean
}

export interface SelectProps<V extends string = string> {
  options: readonly SelectOption<V>[]
  value: V | undefined
  onValueChange: (value: V) => void
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
  name?: string
  /** Имя, если Select используется без Field. */
  'aria-label'?: string
  onBlur?: () => void
  ref?: Ref<HTMLButtonElement>
  className?: string
}

/**
 * Выпадающий список на Radix Select: стрелки, ввод первых букв, Escape, роли listbox/option.
 * Пустой строки в value быть не может (ограничение Radix): «не выбрано» — это `undefined`.
 */
export function Select<V extends string = string>({
  options,
  value,
  onValueChange,
  placeholder = 'Выберите',
  disabled,
  invalid,
  name,
  onBlur,
  ref,
  className,
  ...aria
}: SelectProps<V>) {
  const field = useFieldControl()
  const isInvalid = invalid ?? field?.invalid ?? false
  const isDisabled = disabled ?? field?.disabled ?? false
  return (
    <RSelect.Root value={value} onValueChange={(v) => onValueChange(v as V)} disabled={isDisabled} name={name}>
      <RSelect.Trigger
        ref={ref}
        {...field?.control}
        aria-label={aria['aria-label']}
        aria-invalid={isInvalid || undefined}
        onBlur={onBlur}
        data-invalid={isInvalid || undefined}
        className={cn(
          'group flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-field border border-field-line bg-field px-[11px]',
          'text-left text-[15px] leading-[22px] text-ink outline-none',
          'transition-[border-color,box-shadow,background] duration-(--dur-fast) ease-glass',
          'hover:border-(--glass-line) hover:bg-field-strong',
          'focus-visible:border-blue focus-visible:shadow-[0_0_0_3px_var(--blue-ring)]',
          'data-[state=open]:border-blue data-[state=open]:shadow-[0_0_0_3px_var(--blue-ring)]',
          'data-[invalid]:border-fail data-[invalid]:focus-visible:shadow-[0_0_0_3px_var(--fail-bg)]',
          'data-[disabled]:cursor-not-allowed data-[disabled]:bg-track data-[disabled]:text-ink-3',
          'data-[placeholder]:text-ink-4',
          className,
        )}
      >
        <span className="min-w-0 truncate">
          <RSelect.Value placeholder={placeholder} />
        </span>
        <RSelect.Icon asChild>
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 text-ink-3 transition-transform duration-(--dur-fast) group-data-[state=open]:rotate-180"
          />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content
          position="popper"
          sideOffset={6}
          collisionPadding={12}
          data-density="strong"
          className={cn(
            'glass z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-card',
            'data-[state=open]:animate-[polet-fade-in_var(--dur-fast)_var(--ease)]',
          )}
        >
          <RSelect.Viewport className="p-1">
            {options.map((o) => (
              <RSelect.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className={cn(
                  'relative grid cursor-default grid-cols-[1fr_auto] items-center gap-x-3 rounded-field py-2 pr-2 pl-3 outline-none select-none',
                  'text-[15px] leading-5 text-ink',
                  'data-[highlighted]:bg-blue-soft data-[state=checked]:font-semibold',
                  'data-[disabled]:cursor-not-allowed data-[disabled]:text-ink-4',
                )}
              >
                <span className="min-w-0">
                  <RSelect.ItemText>{o.label}</RSelect.ItemText>
                  {o.description ? <span className="block type-hint font-normal">{o.description}</span> : null}
                </span>
                <RSelect.ItemIndicator>
                  <Check aria-hidden className="size-4 text-blue" />
                </RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  )
}
