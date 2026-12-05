/**
 * «Свой груз…» обратного рейса (DESIGN §3.7): те же поля и проверки, что у формы заявки, без точек —
 * груз едет из Б в А прямой заявки. Валидные значения уходят наверх как `ManualReturn`
 * (выбор плана), невалидные — `null` (предпросмотра нет).
 *
 * Ошибки у полей: после ухода с поля (`onTouched`), по сигналу `revealKey` (нажали «Рассчитать» или
 * «Подтвердить» с незаполненной формой — фокус на первое ошибочное поле) и ошибки 422 сервера
 * (`serverErrors`, пути `return_choice.manual.request.*`).
 */
import { useEffect, useId, useRef } from 'react'
import { FormProvider, useForm, useWatch, type FieldErrors, type Resolver } from 'react-hook-form'
import type { Reference } from '@/api/queries'
import { RequestFieldset } from '@/features/requests/RequestFieldset'
import {
  focusFirstRequestError,
  toFormErrorsObject,
  toManualReturnPayload,
  validateRequestFields,
  type FormErrors,
  type RequestFieldsValues,
} from '@/features/requests/form'
import type { ManualReturn } from './selection'

interface ManualForm {
  manual: RequestFieldsValues
}

export interface ManualReturnFormProps {
  initial: RequestFieldsValues
  offsetMin: number
  cargoPresets?: Reference['cargo_presets']
  /** Валидные значения → тело своего груза; иначе `null`. */
  onChange: (payload: ManualReturn | null) => void
  /** Меняется — показать все ошибки и поставить фокус на первое ошибочное поле. */
  revealKey: number
  /** Ошибки полей из ответа 422 сервера. */
  serverErrors: FormErrors | null
}

export function ManualReturnForm({ initial, offsetMin, cargoPresets, onChange, revealKey, serverErrors }: ManualReturnFormProps) {
  const idPrefix = `plan-manual-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const rootRef = useRef<HTMLFieldSetElement>(null)
  const resolver: Resolver<ManualForm> = async (values) => {
    const errors = validateRequestFields(values.manual, offsetMin)
    return Object.keys(errors).length
      ? { values: {}, errors: toFormErrorsObject(errors, 'manual.') as FieldErrors<ManualForm> }
      : { values, errors: {} }
  }
  const methods = useForm<ManualForm>({ defaultValues: { manual: initial }, mode: 'onTouched', reValidateMode: 'onChange', resolver })
  const values = useWatch({ control: methods.control, name: 'manual' }) as RequestFieldsValues

  // Валидные значения — в выбор плана.
  const valuesKey = JSON.stringify(values)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  useEffect(() => {
    const errors = validateRequestFields(values, offsetMin)
    onChangeRef.current(Object.keys(errors).length ? null : toManualReturnPayload(values, offsetMin))
    // Показанные ошибки снимаются, как только поле исправлено (переключатели и сегменты не всегда
    // запускают проверку сами).
    const shown = Object.keys(methods.formState.errors.manual ?? {}) as (keyof RequestFieldsValues)[]
    if (shown.length) void methods.trigger(shown.map((f) => `manual.${f}` as const))
  }, [valuesKey, offsetMin])

  // Показать все ошибки и фокус на первое ошибочное поле.
  useEffect(() => {
    if (revealKey === 0) return
    void methods.trigger().then(() => {
      const errors = validateRequestFields(methods.getValues('manual'), offsetMin)
      focusFirstRequestError(errors, idPrefix, rootRef.current)
    })
  }, [revealKey])

  // Ошибки сервера — у полей.
  useEffect(() => {
    if (!serverErrors) return
    for (const [field, message] of Object.entries(serverErrors)) {
      if (message) methods.setError(`manual.${field}` as `manual.${keyof RequestFieldsValues}`, { type: 'server', message })
    }
    focusFirstRequestError(serverErrors, idPrefix, rootRef.current)
  }, [serverErrors])

  return (
    <FormProvider {...methods}>
      <fieldset ref={rootRef} className="grid gap-2.5 rounded-card border border-field-line bg-field p-3" aria-label="Свой обратный груз">
        <RequestFieldset idPrefix={idPrefix} namePrefix="manual." cargoPresets={cargoPresets} offsetMin={offsetMin} />
      </fieldset>
    </FormProvider>
  )
}
