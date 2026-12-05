import { describe, expect, it } from 'vitest'
import type { RequestRow } from '@/api/queries'
import {
  emptyFormValues,
  emptyRequestFields,
  FIELD_ORDER,
  firstErrorField,
  formValuesFromRequest,
  mapServerFieldErrors,
  MANUAL_RETURN_ERROR_PREFIX,
  MESSAGES,
  REQUEST_FIELDS_ORDER,
  toCreatePayload,
  toFormErrorsObject,
  toManualReturnPayload,
  toUpdatePayload,
  validateRequestFields,
  validateRequestForm,
  type RequestFieldsValues,
  type RequestFormValues,
} from './form'

const clock = { now_at: '2026-12-07T09:00:00+09:00' }

const valid = (patch: Partial<RequestFormValues> = {}): RequestFormValues =>
  emptyFormValues(clock, {
    origin_id: 'base',
    destination_id: 'pad-north',
    cargo_name: 'Датчик давления',
    cargo_kind: 'part',
    units: '1',
    weight_kg: '4',
    priority: 'emergency',
    reason: 'Остановлен насос',
    causes_downtime: true,
    rate: '10 000',
    deadline_time: '09:45',
    ...patch,
  })

const row101: RequestRow = {
  id: 101,
  version: 3,
  origin_id: 'base',
  destination_id: 'pad-north',
  recipient_unit: null,
  cargo: { name: 'Датчик давления', kind: 'part', units: 1, weight_kg: 4, divisible: false },
  created_at: '2026-12-07T08:40:00+09:00',
  ready_at: '2026-12-07T09:00:00+09:00',
  deadline_at: '2026-12-07T09:45:00+09:00',
  priority: 'emergency',
  reason: 'Остановлен насос',
  causes_downtime: true,
  downtime_rate_rub_per_min: 10000,
  state: 'open',
  plan_id: null,
  plan_direction: null,
  linked_forward_request_id: null,
  source_order_id: null,
  provenance: { kind: 'synthetic', source_id: 'polet-model', note: null, as_of: null },
  updated_at: '2026-12-05T10:00:00+09:00',
  deadline_delta_s: 2700,
}

describe('значения по умолчанию', () => {
  it('готовность — от часов сценария, срок — та же дата, время не подставляется', () => {
    const v = emptyFormValues(clock)
    expect(v.ready_time).toBe('09:00')
    expect(v.ready_date).toBe('2026-12-07')
    expect(v.deadline_date).toBe('2026-12-07')
    expect(v.deadline_time).toBe('')
    expect(v.priority).toBeNull()
  })
  it('изменение — поля из записи, время по смещению строки, число с запятой', () => {
    const v = formValuesFromRequest({ ...row101, cargo: { ...row101.cargo, weight_kg: 2.5 } })
    expect(v.ready_time).toBe('09:00')
    expect(v.deadline_time).toBe('09:45')
    expect(v.weight_kg).toBe('2,5')
    expect(v.rate).toBe('10000')
    expect(v.reason).toBe('Остановлен насос')
  })
})

describe('проверка формы', () => {
  it('корректная заявка проходит', () => {
    expect(validateRequestForm(valid())).toEqual({})
  })
  it('одинаковые точки, нулевая масса, дробное количество — ошибки у своих полей (приёмка № 2)', () => {
    const e = validateRequestForm(valid({ destination_id: 'base', weight_kg: '0', units: '1,5' }))
    expect(e.destination_id).toBe(MESSAGES.samePoints)
    expect(e.weight_kg).toBe(MESSAGES.weight)
    expect(e.units).toBe(MESSAGES.units)
    expect(firstErrorField(e)).toBe('destination_id')
  })
  it('пустое — «укажите», а не ноль', () => {
    const e = validateRequestForm(valid({ weight_kg: '', units: '', cargo_name: '  ' }))
    expect(e.weight_kg).toBe(MESSAGES.weightEmpty)
    expect(e.units).toBe(MESSAGES.unitsEmpty)
    expect(e.cargo_name).toBe(MESSAGES.cargoName)
  })
  it('аварийная без причины, отрицательная ставка, нет приоритета', () => {
    expect(validateRequestForm(valid({ reason: '' })).reason).toBe(MESSAGES.reason)
    expect(validateRequestForm(valid({ rate: '-5' })).rate).toBe(MESSAGES.rate)
    expect(validateRequestForm(valid({ priority: null, reason: '' })).priority).toBe(MESSAGES.priority)
  })
  it('пустая ставка при простое — допустима (неизвестна); без простоя ставка не проверяется', () => {
    expect(validateRequestForm(valid({ rate: '' }))).toEqual({})
    expect(validateRequestForm(valid({ causes_downtime: false, rate: 'абв' }))).toEqual({})
  })
  it('время: формат и порядок «срок позже готовности»', () => {
    expect(validateRequestForm(valid({ deadline_time: '25:00' })).deadline_time).toBe(MESSAGES.deadlineTime)
    expect(validateRequestForm(valid({ ready_date: '' })).ready_date).toBe(MESSAGES.date)
    expect(validateRequestForm(valid({ deadline_time: '09:00' })).deadline_time).toBe(MESSAGES.order)
    // На следующий день раньше по часам — но позже по дате.
    expect(validateRequestForm(valid({ deadline_time: '08:00', deadline_date: '2026-12-08' }))).toEqual({})
  })
})

describe('тело запроса', () => {
  it('создание: строки ISO со смещением +09:00, числа, null вместо пустого', () => {
    const body = toCreatePayload(valid({ recipient_unit: '  ', weight_kg: '4,5', deadline_time: '9:45' }))
    expect(body).toEqual({
      origin_id: 'base',
      destination_id: 'pad-north',
      recipient_unit: null,
      cargo: { name: 'Датчик давления', kind: 'part', units: 1, weight_kg: 4.5, divisible: false },
      ready_at: '2026-12-07T09:00:00+09:00',
      deadline_at: '2026-12-07T09:45:00+09:00',
      priority: 'emergency',
      reason: 'Остановлен насос',
      causes_downtime: true,
      downtime_rate_rub_per_min: 10000,
    })
  })
  it('ставка: пусто при простое — явный null; без простоя — null; ноль — ноль', () => {
    expect(toCreatePayload(valid({ rate: '' })).downtime_rate_rub_per_min).toBeNull()
    expect(toCreatePayload(valid({ causes_downtime: false, rate: '500' })).downtime_rate_rub_per_min).toBeNull()
    expect(toCreatePayload(valid({ rate: '0' })).downtime_rate_rub_per_min).toBe(0)
  })
  it('изменение: только затронутые ключи и ожидаемая версия; груз целиком', () => {
    const v = formValuesFromRequest(row101)
    v.units = '2'
    v.recipient_unit = 'Цех'
    expect(toUpdatePayload(v, 3, 540, ['units', 'recipient_unit'])).toEqual({
      expected_version: 3,
      recipient_unit: 'Цех',
      cargo: { name: 'Датчик давления', kind: 'part', units: 2, weight_kg: 4, divisible: false },
    })
    expect(toUpdatePayload(v, 3, 540, ['deadline_date'])).toEqual({ expected_version: 3, deadline_at: '2026-12-07T09:45:00+09:00' })
    expect(Object.keys(toUpdatePayload(v, 3))).toContain('origin_id')
  })
})

describe('ошибки сервера → поля формы', () => {
  it('пути 422 раскладываются по полям; лишние пути — в общую плашку', () => {
    const { errors, other } = mapServerFieldErrors([
      { path: 'cargo.units', message: 'Количество должно быть целым числом' },
      { path: 'cargo.weight_kg', message: 'Вес должен быть больше нуля' },
      { path: 'destination_id', message: 'Пункты отправления и назначения должны различаться' },
      { path: 'deadline_at', message: 'Срок должен быть позже готовности' },
      { path: 'ready_at', message: 'Укажите время со смещением' },
      { path: 'downtime_rate_rub_per_min', message: 'Ставка простоя не может быть отрицательной' },
      { path: 'reason', message: 'Для аварийной заявки укажите причину' },
      { path: 'expected_version', message: 'Заявка изменена' },
    ])
    expect(errors).toEqual({
      units: 'Количество должно быть целым числом',
      weight_kg: 'Вес должен быть больше нуля',
      destination_id: 'Пункты отправления и назначения должны различаться',
      deadline_time: 'Срок должен быть позже готовности',
      ready_time: 'Укажите время со смещением',
      rate: 'Ставка простоя не может быть отрицательной',
      reason: 'Для аварийной заявки укажите причину',
    })
    expect(other).toEqual(['Заявка изменена'])
    expect(firstErrorField(errors)).toBe('destination_id')
  })
  it('префикс body. и повтор пути — первое сообщение', () => {
    const { errors } = mapServerFieldErrors([
      { path: 'body.cargo.name', message: 'Укажите название' },
      { path: 'cargo.name', message: 'Другое' },
    ])
    expect(errors).toEqual({ cargo_name: 'Укажите название' })
  })
})

describe('поля без точек (свой груз на экране плана)', () => {
  const fields = (patch: Partial<RequestFieldsValues> = {}): RequestFieldsValues =>
    emptyRequestFields(clock, {
      recipient_unit: 'Лаборатория',
      cargo_name: 'Пробы нефти',
      cargo_kind: 'sample',
      units: '3',
      weight_kg: '7,5',
      priority: 'routine',
      deadline_time: '15:00',
      ...patch,
    })

  it('значения по умолчанию — от часов сценария, без точек', () => {
    const v = emptyRequestFields(clock)
    expect(v).not.toHaveProperty('origin_id')
    expect(v).not.toHaveProperty('destination_id')
    expect(v).toMatchObject({ ready_time: '09:00', ready_date: '2026-12-07', deadline_time: '', deadline_date: '2026-12-07', units: '1', priority: null })
    expect(emptyRequestFields(undefined)).toMatchObject({ ready_time: '', ready_date: '', deadline_date: '' })
    const { origin_id: _o, destination_id: _d, ...rest } = emptyFormValues(clock)
    expect(rest).toEqual(v)
  })

  it('порядок полей формы — точки, затем поля без точек', () => {
    expect(FIELD_ORDER).toEqual(['origin_id', 'destination_id', ...REQUEST_FIELDS_ORDER])
    expect(REQUEST_FIELDS_ORDER).not.toContain('origin_id')
  })

  it('проверка без точек: верные поля — без ошибок, точки не требуются', () => {
    expect(validateRequestFields(fields())).toEqual({})
  })

  it('проверка без точек ловит те же ошибки, что и форма заявки', () => {
    const e = validateRequestFields(fields({ cargo_name: ' ', units: '1,5', weight_kg: '0', priority: 'emergency', deadline_time: '08:00' }))
    expect(e).toEqual({
      cargo_name: MESSAGES.cargoName,
      units: MESSAGES.units,
      weight_kg: MESSAGES.weight,
      reason: MESSAGES.reason,
      deadline_time: MESSAGES.order,
    })
    const full = validateRequestForm({ origin_id: '', destination_id: '', ...fields({ weight_kg: '' }) })
    expect(full).toEqual({ origin_id: MESSAGES.origin, destination_id: MESSAGES.destination, weight_kg: MESSAGES.weightEmpty })
  })

  it('тело ManualReturn: строки ISO +09:00, пустое — null, без точек', () => {
    expect(toManualReturnPayload(fields())).toEqual({
      recipient_unit: 'Лаборатория',
      cargo: { name: 'Пробы нефти', kind: 'sample', units: 3, weight_kg: 7.5, divisible: false },
      ready_at: '2026-12-07T09:00:00+09:00',
      deadline_at: '2026-12-07T15:00:00+09:00',
      priority: 'routine',
      reason: null,
      causes_downtime: false,
      downtime_rate_rub_per_min: null,
    })
    const p = toManualReturnPayload(fields({ recipient_unit: ' ', causes_downtime: true, rate: '' }))
    expect(p.recipient_unit).toBeNull()
    expect(p.causes_downtime).toBe(true)
    // Ставка неизвестна — null, а не ноль.
    expect(p.downtime_rate_rub_per_min).toBeNull()
    expect(toManualReturnPayload(fields({ causes_downtime: true, rate: '0' })).downtime_rate_rub_per_min).toBe(0)
  })

  it('тело заявки = точки + ManualReturn', () => {
    const v = valid()
    expect(toCreatePayload(v)).toEqual({ origin_id: 'base', destination_id: 'pad-north', ...toManualReturnPayload(v) })
  })

  it('ошибки плана с префиксом return_choice.manual.request. ложатся на поля', () => {
    expect(MANUAL_RETURN_ERROR_PREFIX).toBe('return_choice.manual.request.')
    const r = mapServerFieldErrors(
      [
        { path: 'return_choice.manual.request.cargo.units', message: 'Количество — целое число от 1' },
        { path: 'body.return_choice.manual.request.deadline_at', message: 'Срок раньше готовности' },
        { path: 'return_choice.manual.request.downtime_rate_rub_per_min', message: 'Ставка не может быть отрицательной' },
        { path: 'outbound_request_id', message: 'Заявка не найдена' },
        { path: 'return_choice.manual.request', message: 'Неверный груз' },
      ],
      MANUAL_RETURN_ERROR_PREFIX,
    )
    expect(r.errors).toEqual({
      units: 'Количество — целое число от 1',
      deadline_time: 'Срок раньше готовности',
      rate: 'Ставка не может быть отрицательной',
    })
    expect(r.other).toEqual(['Заявка не найдена', 'Неверный груз'])
  })

  it('с префиксом пути без него на поля не ложатся', () => {
    const r = mapServerFieldErrors([{ path: 'cargo.units', message: 'x' }], MANUAL_RETURN_ERROR_PREFIX)
    expect(r.errors).toEqual({})
    expect(r.other).toEqual(['x'])
  })

  it('ошибки → объект ошибок react-hook-form, в том числе во вложенном объекте', () => {
    expect(toFormErrorsObject({ units: 'a' })).toEqual({ units: { type: 'validate', message: 'a' } })
    expect(toFormErrorsObject({ units: 'a', rate: 'b' }, 'return.manual.')).toEqual({
      return: { manual: { units: { type: 'validate', message: 'a' }, rate: { type: 'validate', message: 'b' } } },
    })
  })
})
