// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FormProvider, useForm, type FieldErrors, type Resolver } from 'react-hook-form'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  emptyRequestFields,
  focusFirstRequestError,
  toFormErrorsObject,
  toManualReturnPayload,
  validateRequestFields,
  type ManualReturn,
  type RequestFieldsValues,
} from './form'
import { RequestFieldset } from './RequestFieldset'

afterEach(cleanup)

// Radix (флажок, переключатель) измеряет размер элемента; в jsdom наблюдателя нет.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

const clock = { now_at: '2026-12-07T09:00:00+09:00' }
type PlanForm = { note: string; manual: RequestFieldsValues }

/** Чужая форма: поля заявки во вложенном объекте `manual`, своя кнопка отправки. */
function PlanLikeForm({ onSend }: { onSend: (body: ManualReturn) => void }) {
  const resolver: Resolver<PlanForm> = async (values) => {
    const e = validateRequestFields(values.manual)
    return Object.keys(e).length
      ? { values: {}, errors: toFormErrorsObject(e, 'manual.') as FieldErrors<PlanForm> }
      : { values, errors: {} }
  }
  const methods = useForm<PlanForm>({ defaultValues: { note: '', manual: emptyRequestFields(clock) }, resolver, shouldFocusError: false })
  return (
    <FormProvider {...methods}>
      <form
        noValidate
        onSubmit={methods.handleSubmit(
          (v) => onSend(toManualReturnPayload(v.manual)),
          (e) => {
            const manual = (e.manual ?? {}) as Record<string, { message?: string } | undefined>
            focusFirstRequestError(Object.fromEntries(Object.entries(manual).map(([k, v]) => [k, v?.message ?? ''])), 'own')
          },
        )}
      >
        <RequestFieldset idPrefix="own" namePrefix="manual." />
        <button type="submit">Рассчитать</button>
      </form>
    </FormProvider>
  )
}

describe('RequestFieldset', () => {
  it('поля без точек, раздел «Получатель», ошибки у полей во вложенной форме', async () => {
    const onSend = vi.fn()
    render(<PlanLikeForm onSend={onSend} />)
    expect(screen.queryByText('Откуда')).toBeNull()
    expect(screen.getByText('Получатель')).toBeTruthy()
    expect(screen.getByLabelText(/Название/)).toBeTruthy()
    expect((screen.getByLabelText(/Готов к выдаче/) as HTMLInputElement).value).toBe('09:00')

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Рассчитать' })))
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByText('Укажите название груза')).toBeTruthy()
    expect(screen.getByText('Выберите приоритет')).toBeTruthy()
    const name = screen.getByLabelText(/Название/)
    expect(name.getAttribute('aria-describedby')).toContain('own-cargo_name-error')
  })

  it('верные поля → тело ManualReturn', async () => {
    const onSend = vi.fn()
    render(<PlanLikeForm onSend={onSend} />)
    fireEvent.change(screen.getByLabelText(/Название/), { target: { value: 'Пробы' } })
    fireEvent.change(screen.getByLabelText(/Общая масса/), { target: { value: '2,5' } })
    fireEvent.change(screen.getByLabelText(/Доставить до/), { target: { value: '15:00' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Плановая' }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Рассчитать' })))
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({
        cargo: expect.objectContaining({ name: 'Пробы', weight_kg: 2.5, units: 1 }),
        priority: 'routine',
        ready_at: '2026-12-07T09:00:00+09:00',
        deadline_at: '2026-12-07T15:00:00+09:00',
      }),
    )
  })
})
