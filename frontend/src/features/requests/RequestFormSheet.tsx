/**
 * Форма «Новая заявка» / «Изменить заявку» (DESIGN §3.6, §7) — боковой лист из плотного стекла
 * поверх левой панели.
 *
 * - Ошибка — у своего поля (подпись, `aria-describedby`); при отправке фокус уходит на первое ошибочное поле.
 * - Ошибки сервера 422 (`fields[].path`) раскладываются по полям; запись в очереди при ошибке не появляется.
 * - 409 `version_conflict` — «Заявку изменили в другой вкладке» и «Обновить»; введённое не теряется.
 * - 409 `request_unavailable` — пояснение сервера с номером плана.
 * - Время — ЧЧ:ММ и дата по смещению сценария; на сервер уходят строки ISO со смещением `+09:00`.
 * - Поля без точек — `RequestFieldset` (тот же набор — в форме «Свой груз» на экране плана).
 */
import { useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useRef, useState } from 'react'
import { Controller, FormProvider, useForm, type FieldErrors, type Resolver } from 'react-hook-form'
import { Link } from 'react-router'
import { isApiError } from '@/api/client'
import type { Clock, Point, Reference, RequestRow } from '@/api/queries'
import { Banner, Button, Field, Select, SideSheet, Skeleton } from '@/shared/ui'
import { refreshRequest, useCreateRequest, useUpdateRequest } from './api'
import {
  emptyFormValues,
  FIELD_ORDER,
  focusFirstRequestError,
  formValuesFromRequest,
  mapServerFieldErrors,
  requestFieldId,
  SCENARIO_OFFSET_MIN,
  toCreatePayload,
  toFormErrorsObject,
  toUpdatePayload,
  validateRequestForm,
  type FormErrors,
  type RequestFormField,
  type RequestFormValues,
} from './form'
import { RequestFieldset } from './RequestFieldset'

export type RequestEditor = { kind: 'create' } | { kind: 'edit'; request: RequestRow }

export interface RequestFormSheetProps {
  editor: RequestEditor | null
  onClose: () => void
  /** Заявка создана или сохранена (ответ сервера). */
  onSaved: (row: RequestRow, kind: RequestEditor['kind']) => void
  reference: Reference | undefined
  clock: Clock | undefined
  clockPending: boolean
}

export function RequestFormSheet({ editor, onClose, onSaved, reference, clock, clockPending }: RequestFormSheetProps) {
  const open = editor !== null
  const title = editor?.kind === 'edit' ? `Изменить заявку № ${editor.request.id}` : 'Новая заявка'
  const formId = useId().replace(/:/g, '')
  const ready = editor?.kind === 'edit' || !clockPending
  return (
    <SideSheet
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      side="left"
      width={404}
      title={title}
      description={editor?.kind === 'edit' ? 'Изменить можно только открытую заявку' : 'Запрос площадки или базы на доставку груза'}
      footer={
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Button type="submit" form={formId} variant="primary" size="l" disabled={!ready}>
            {editor?.kind === 'edit' ? 'Сохранить изменения' : 'Создать заявку'}
          </Button>
          <Button size="l" onClick={onClose}>
            Отмена
          </Button>
        </div>
      }
    >
      {!editor ? null : !ready ? (
        <div className="grid gap-3" aria-busy>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <RequestForm
          key={editor.kind === 'edit' ? `edit-${editor.request.id}` : 'create'}
          formId={formId}
          editor={editor}
          reference={reference}
          clock={clock}
          onSaved={onSaved}
        />
      )}
    </SideSheet>
  )
}

type BannerState =
  | { kind: 'version' }
  | { kind: 'refreshed'; version: number }
  | { kind: 'unavailable'; message: string; planId: number | null }
  | { kind: 'network' }
  | { kind: 'error'; message: string }

function RequestForm({
  formId,
  editor,
  reference,
  clock,
  onSaved,
}: {
  formId: string
  editor: RequestEditor
  reference: Reference | undefined
  clock: Clock | undefined
  onSaved: RequestFormSheetProps['onSaved']
}) {
  const client = useQueryClient()
  const offsetMin = clock?.utc_offset_min ?? SCENARIO_OFFSET_MIN
  const editId = editor.kind === 'edit' ? editor.request.id : 0
  const create = useCreateRequest()
  const update = useUpdateRequest(editId)
  const [baseVersion, setBaseVersion] = useState(editor.kind === 'edit' ? editor.request.version : 0)
  const [banner, setBanner] = useState<BannerState | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)

  const defaultValues = useMemo(
    () => (editor.kind === 'edit' ? formValuesFromRequest(editor.request) : emptyFormValues(clock)),
    // Значения по умолчанию — один раз на открытие формы (форма монтируется заново при каждом открытии).
    [],
  )
  const resolver: Resolver<RequestFormValues> = async (values) => {
    const errors = validateRequestForm(values, offsetMin)
    return Object.keys(errors).length
      ? { values: {}, errors: toFormErrorsObject(errors) as FieldErrors<RequestFormValues> }
      : { values, errors: {} }
  }
  const methods = useForm<RequestFormValues>({
    defaultValues,
    resolver,
    mode: 'onSubmit',
    reValidateMode: 'onChange',
    shouldFocusError: false,
  })
  const { control, handleSubmit, setError, formState } = methods
  const err = (name: RequestFormField) => formState.errors[name]?.message as string | undefined
  const id = (name: RequestFormField) => requestFieldId(formId, name)
  const focusFirst = (e: FormErrors) => focusFirstRequestError(e, formId, formRef.current)

  async function onValid(values: RequestFormValues) {
    setBanner(null)
    try {
      let row: RequestRow
      if (editor.kind === 'edit') {
        const changed = FIELD_ORDER.filter((f) => values[f] !== defaultValues[f])
        // Ничего не меняли — сохранять нечего.
        row = changed.length ? await update.mutateAsync(toUpdatePayload(values, baseVersion, offsetMin, changed)) : editor.request
      } else {
        row = await create.mutateAsync(toCreatePayload(values, offsetMin))
      }
      onSaved(row, editor.kind)
    } catch (e) {
      if (!isApiError(e)) {
        setBanner({ kind: 'error', message: 'Не удалось сохранить заявку' })
        return
      }
      if (e.isNetwork) {
        setBanner({ kind: 'network' })
      } else if (e.code === 'validation_error') {
        const mapped = mapServerFieldErrors(e.fields)
        for (const [name, message] of Object.entries(mapped.errors)) setError(name as RequestFormField, { type: 'server', message })
        if (mapped.other.length || Object.keys(mapped.errors).length === 0) {
          setBanner({ kind: 'error', message: mapped.other.length ? mapped.other.join('. ') : e.message })
        }
        focusFirst(mapped.errors)
      } else if (e.code === 'version_conflict') {
        setBanner({ kind: 'version' })
      } else if (e.code === 'request_unavailable') {
        setBanner({ kind: 'unavailable', message: e.message, planId: null })
        if (editor.kind === 'edit') {
          refreshRequest(client, editor.request.id)
            .then((row) => setBanner({ kind: 'unavailable', message: e.message, planId: row.plan_id }))
            .catch(() => undefined)
        }
      } else {
        setBanner({ kind: 'error', message: e.message })
      }
    }
  }

  async function onRefresh() {
    if (editor.kind !== 'edit') return
    setRefreshing(true)
    try {
      const row = await refreshRequest(client, editor.request.id)
      if (row.state !== 'open') {
        setBanner({
          kind: 'unavailable',
          message: row.plan_id
            ? `Заявка № ${row.id} назначена в план № ${row.plan_id}. Сначала отмените план`
            : `Заявка № ${row.id} больше не открыта — изменить её нельзя`,
          planId: row.plan_id,
        })
      } else {
        setBaseVersion(row.version)
        setBanner({ kind: 'refreshed', version: row.version })
      }
    } catch (e) {
      setBanner(isApiError(e) && e.isNetwork ? { kind: 'network' } : { kind: 'error', message: 'Не удалось перечитать заявку' })
    } finally {
      setRefreshing(false)
    }
  }

  const points: readonly Point[] = reference?.points ?? []
  const pointOptions = points.map((p) => ({ value: p.id, label: p.name, description: p.role === 'base' ? 'База' : undefined }))
  const submitting = create.isPending || update.isPending

  return (
    <FormProvider {...methods}>
      <form
        ref={formRef}
        id={formId}
        noValidate
        aria-busy={submitting || undefined}
        onSubmit={handleSubmit(onValid, (e) =>
          focusFirst(Object.fromEntries(Object.entries(e).map(([k, v]) => [k, String(v?.message ?? '')])) as FormErrors),
        )}
        // relative: скрытые поля Radix (флажок, переключатель) позиционируются абсолютно — пусть внутри формы,
        // иначе они раздувают стеклянный лист, и фокус на поле прокручивает его вместе с заголовком.
        className="relative grid gap-3"
      >
        {banner ? <FormBanner banner={banner} onRefresh={onRefresh} refreshing={refreshing} /> : null}

        <RequestFieldset
          idPrefix={formId}
          cargoPresets={reference?.cargo_presets}
          offsetMin={offsetMin}
          route={
            <div className="grid grid-cols-2 items-start gap-2">
              <Field label="Откуда" required error={err('origin_id')} id={id('origin_id')}>
                <Controller
                  control={control}
                  name="origin_id"
                  render={({ field }) => (
                    <Select
                      ref={field.ref}
                      options={pointOptions}
                      value={field.value}
                      onValueChange={field.onChange}
                      onBlur={field.onBlur}
                      placeholder="Выберите точку"
                    />
                  )}
                />
              </Field>
              <Field label="Куда" required error={err('destination_id')} id={id('destination_id')}>
                <Controller
                  control={control}
                  name="destination_id"
                  render={({ field }) => (
                    <Select
                      ref={field.ref}
                      options={pointOptions}
                      value={field.value}
                      onValueChange={field.onChange}
                      onBlur={field.onBlur}
                      placeholder="Выберите точку"
                    />
                  )}
                />
              </Field>
            </div>
          }
        />
        {submitting ? (
          <p role="status" className="type-secondary text-ink-3">
            Сохраняем заявку…
          </p>
        ) : null}
      </form>
    </FormProvider>
  )
}

function FormBanner({ banner, onRefresh, refreshing }: { banner: BannerState; onRefresh: () => void; refreshing: boolean }) {
  switch (banner.kind) {
    case 'version':
      return (
        <Banner
          tone="risk"
          role="alert"
          title="Заявку изменили в другой вкладке."
          action={
            <Button onClick={onRefresh} loading={refreshing}>
              Обновить
            </Button>
          }
        >
          Введённое осталось в форме.
        </Banner>
      )
    case 'refreshed':
      return (
        <Banner tone="info" role="status">
          Заявка перечитана с сервера. Ваши изменения остались в форме — сохраните ещё раз, чтобы записать их.
        </Banner>
      )
    case 'unavailable':
      return (
        <Banner
          tone="fail"
          role="alert"
          action={
            banner.planId !== null ? (
              <Link to={`/plans/${banner.planId}`} className="text-[13px] font-semibold text-blue underline-offset-2 focus-ring hover:underline">
                План № {banner.planId}
              </Link>
            ) : undefined
          }
        >
          {banner.message}
        </Banner>
      )
    case 'network':
      return (
        <Banner tone="fail" role="alert">
          Нет связи с сервером расчётов. Введённое осталось в форме — попробуйте сохранить ещё раз.
        </Banner>
      )
    default:
      return (
        <Banner tone="fail" role="alert">
          {banner.message}
        </Banner>
      )
  }
}
