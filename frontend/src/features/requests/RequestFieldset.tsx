/**
 * Поля заявки без точек (DESIGN §3.6): получатель, груз, срочность, время.
 *
 * Общая часть формы «Новая заявка» / «Изменить заявку» и формы «Свой груз» на экране плана.
 * Своей кнопки отправки и листа нет: компонент работает внутри чужого `<form>` через
 * `useFormContext` react-hook-form — оберните форму в `<FormProvider {...methods}>`.
 *
 * - Значения — `RequestFieldsValues` (по умолчанию `emptyRequestFields(clock)`), проверка —
 *   `validateRequestFields`, тело — `toManualReturnPayload` / `toCreatePayload` (`form.ts`).
 * - Если поля лежат во вложенном объекте формы, передайте `namePrefix` (например, `'manual.'`).
 * - Id элементов — `requestFieldId(idPrefix, поле)`: по ним `focusFirstRequestError` ставит фокус
 *   на первое ошибочное поле; ошибка у поля связана через `aria-describedby`.
 */
import type { ReactNode } from 'react'
import { Controller, get, useFormContext, useFormState, useWatch, type UseFormRegisterReturn } from 'react-hook-form'
import type { Reference, RequestPriority } from '@/api/queries'
import { parseDecimalInput } from '@/shared/lib/number-input'
import {
  Checkbox,
  Field,
  NumberField,
  PriorityChip,
  PRIORITY_TEXT,
  SectionTitle,
  SegmentedControl,
  Select,
  Separator,
  Switch,
  TextField,
} from '@/shared/ui'
import { CARGO_KIND_TEXT, PRIORITY_HINT, PRIORITY_ORDER, perUnitLine, type CargoKind } from './display'
import { requestFieldId, SCENARIO_OFFSET_MIN, type RequestFieldsField } from './form'
import { localTimeCaption } from './time'

export interface RequestFieldsetProps {
  /** Префикс id элементов: `${idPrefix}-${поле}`. Уникален на странице (например, из `useId`). */
  idPrefix: string
  /** Префикс имён полей в форме, если они во вложенном объекте: `'manual.'`. По умолчанию — корень формы. */
  namePrefix?: string
  /** Готовые названия груза для подсказки (`reference.cargo_presets`). */
  cargoPresets?: Reference['cargo_presets']
  /** Смещение часов сценария, минуты (`clock.utc_offset_min`): подпись «местное время, UTC+9». */
  offsetMin?: number
  /** Поля точек перед получателем; тогда раздел называется «Маршрут», иначе — «Получатель». */
  route?: ReactNode
}

const kindOptions = (Object.keys(CARGO_KIND_TEXT) as CargoKind[]).map((k) => ({ value: k, label: CARGO_KIND_TEXT[k] }))

export function RequestFieldset({ idPrefix, namePrefix = '', cargoPresets = [], offsetMin = SCENARIO_OFFSET_MIN, route }: RequestFieldsetProps) {
  const { register, control } = useFormContext()
  const { errors } = useFormState({ control })
  const name = (f: RequestFieldsField) => `${namePrefix}${f}`
  const err = (f: RequestFieldsField) => {
    const message: unknown = (get(errors, name(f)) as { message?: unknown } | undefined)?.message
    return typeof message === 'string' && message ? message : undefined
  }
  const id = (f: RequestFieldsField) => requestFieldId(idPrefix, f)

  const [causesDowntime, priority, unitsText, weightText] = useWatch({
    control,
    name: [name('causes_downtime'), name('priority'), name('units'), name('weight_kg')],
  }) as [boolean, RequestPriority | null, string, string]
  const perUnit = perUnitLine(parseDecimalInput(weightText ?? ''), parseDecimalInput(unitsText ?? ''))
  const caption = localTimeCaption(offsetMin)

  return (
    <>
      <SectionTitle>{route ? 'Маршрут' : 'Получатель'}</SectionTitle>
      {route}
      <Field
        label="Подразделение-получатель"
        hint="Необязательно, например «Лаборатория»"
        error={err('recipient_unit')}
        id={id('recipient_unit')}
      >
        <TextField {...register(name('recipient_unit'))} autoComplete="off" />
      </Field>

      <Separator />
      <SectionTitle>Груз</SectionTitle>
      <Field label="Название" required error={err('cargo_name')} id={id('cargo_name')} hint="Выберите из списка или введите своё">
        <TextField {...register(name('cargo_name'))} list={`${idPrefix}-presets`} autoComplete="off" />
      </Field>
      <datalist id={`${idPrefix}-presets`}>
        {cargoPresets.map((p) => (
          <option key={p.id} value={p.name} />
        ))}
      </datalist>
      <div className="grid grid-cols-2 items-start gap-2">
        <Field label="Тип груза" error={err('cargo_kind')} id={id('cargo_kind')}>
          <Controller
            control={control}
            name={name('cargo_kind')}
            render={({ field }) => (
              <Select ref={field.ref} options={kindOptions} value={field.value} onValueChange={field.onChange} onBlur={field.onBlur} />
            )}
          />
        </Field>
        <Field label="Количество мест" required error={err('units')} id={id('units')}>
          <NumberField {...register(name('units'))} inputMode="numeric" unit="мест" />
        </Field>
      </div>
      <Field label="Общая масса" required error={err('weight_kg')} id={id('weight_kg')} hint={perUnit ?? undefined}>
        <NumberField {...register(name('weight_kg'))} unit="кг" />
      </Field>
      <div id={id('divisible')}>
        <Controller
          control={control}
          name={name('divisible')}
          render={({ field }) => (
            <Checkbox
              ref={field.ref}
              checked={field.value}
              onCheckedChange={field.onChange}
              label="Можно делить по местам"
              description="Места можно везти разными рейсами"
            />
          )}
        />
      </div>

      <Separator />
      <SectionTitle>Срочность</SectionTitle>
      <PriorityField
        id={id('priority')}
        error={err('priority')}
        control={
          <Controller
            control={control}
            name={name('priority')}
            render={({ field }) => (
              <SegmentedControl<RequestPriority>
                ref={field.ref}
                aria-labelledby={`${id('priority')}-label`}
                invalid={Boolean(err('priority'))}
                value={field.value}
                onValueChange={field.onChange}
                options={PRIORITY_ORDER.map((p) => ({ value: p, label: <PriorityChip priority={p} className="text-[12px]" />, ariaLabel: PRIORITY_TEXT[p] }))}
                className="h-10"
              />
            )}
          />
        }
        hint={priority ? PRIORITY_HINT[priority] : 'Аварийная — остановлено оборудование; срочная — жёсткий срок; плановая — обычное снабжение'}
      />
      <Field
        label={priority === 'emergency' ? 'Причина' : 'Причина (необязательно)'}
        required={priority === 'emergency'}
        error={err('reason')}
        id={id('reason')}
        hint={priority === 'emergency' ? 'Обязательна для аварийной: «Остановлен насос»' : undefined}
      >
        <TextField {...register(name('reason'))} autoComplete="off" />
      </Field>
      <div id={id('causes_downtime')}>
        <Controller
          control={control}
          name={name('causes_downtime')}
          render={({ field }) => (
            <Switch
              ref={field.ref}
              checked={field.value}
              onCheckedChange={field.onChange}
              label="Производство простаивает"
              description="Задержка доставки вызывает потери"
            />
          )}
        />
      </div>
      {causesDowntime ? (
        <Field label="Ставка потерь" error={err('rate')} id={id('rate')} hint="Пусто — ставка неизвестна. Ноль — заданное значение">
          <NumberField {...register(name('rate'))} unit="₽/мин" />
        </Field>
      ) : null}

      <Separator />
      <SectionTitle hint={caption}>Время</SectionTitle>
      <TimeDateField
        label="Готов к выдаче"
        timeId={id('ready_time')}
        dateId={id('ready_date')}
        timeError={err('ready_time')}
        dateError={err('ready_date')}
        caption={caption}
        timeInput={register(name('ready_time'))}
        dateInput={register(name('ready_date'))}
        dateLabel="Дата готовности"
      />
      <TimeDateField
        label="Доставить до"
        timeId={id('deadline_time')}
        dateId={id('deadline_date')}
        timeError={err('deadline_time')}
        dateError={err('deadline_date')}
        caption={caption}
        timeInput={register(name('deadline_time'))}
        dateInput={register(name('deadline_date'))}
        dateLabel="Дата срока доставки"
      />
    </>
  )
}

function PriorityField({ id, error, control, hint }: { id: string; error?: string; control: ReactNode; hint: string }) {
  return (
    <div className="grid gap-1" id={id} data-invalid={error ? true : undefined}>
      <span id={`${id}-label`} className="type-label">
        Приоритет
      </span>
      <div role="group" aria-labelledby={`${id}-label`} aria-describedby={[error ? `${id}-error` : null, `${id}-hint`].filter(Boolean).join(' ')}>
        {control}
      </div>
      {error ? (
        <p id={`${id}-error`} className="text-[12px] leading-4 font-[550] text-fail">
          {error}
        </p>
      ) : null}
      <p id={`${id}-hint`} className="type-hint">
        {hint}
      </p>
    </div>
  )
}

function TimeDateField({
  label,
  timeId,
  dateId,
  timeError,
  dateError,
  caption,
  timeInput,
  dateInput,
  dateLabel,
}: {
  label: string
  timeId: string
  dateId: string
  timeError?: string
  dateError?: string
  caption: string
  timeInput: UseFormRegisterReturn
  dateInput: UseFormRegisterReturn
  dateLabel: string
}) {
  const error = timeError ?? dateError
  return (
    <Field label={label} required error={error} hint={caption} id={timeId}>
      <div className="grid grid-cols-[104px_1fr] gap-2">
        <TextField
          {...timeInput}
          invalid={Boolean(timeError)}
          inputMode="numeric"
          placeholder="ЧЧ:ММ"
          autoComplete="off"
          maxLength={5}
          className="type-mono text-[15px]"
        />
        <TextField
          {...dateInput}
          id={dateId}
          type="date"
          aria-label={`${dateLabel}, ${caption}`}
          aria-describedby={[error ? `${timeId}-error` : null, `${timeId}-hint`].filter(Boolean).join(' ')}
          invalid={Boolean(dateError)}
        />
      </div>
    </Field>
  )
}
