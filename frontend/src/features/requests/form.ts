/**
 * Форма «Новая заявка» / «Изменить заявку» (DESIGN §3.6, ARCHITECTURE §15.3): значения полей,
 * значения по умолчанию от часов сценария, проверка, сборка тела запроса и сопоставление ошибок
 * сервера (`fields[].path`) полям формы.
 *
 * Значения полей — строки, как их ввёл человек: пустое поле — «нет значения», а не ноль.
 * Окончательную проверку делает сервер; здесь — те же правила, чтобы ошибка была у поля сразу
 * и запрос с заведомо неверными данными не уходил.
 */
import type { Clock, RequestPriority, RequestRow } from '@/api/queries'
import type { Schema } from '@/api/client'
import { parseDecimalInput } from '@/shared/lib/number-input'
import type { CargoKind } from './display'
import { buildAt, isLaterAt, isValidDate, normalizeTimeInput, splitAt } from './time'

export type RequestCreate = Schema<'RequestCreate'>
export type RequestUpdate = Schema<'RequestUpdate'>
/** Тело «своего груза» обратного рейса (`return_choice: {kind: 'manual', request}`), SPEC_QUEUE_AND_RETURN. */
export type ManualReturn = Schema<'ManualReturn'>

/**
 * Поля заявки без точек: груз, срочность, время, получатель. Общая часть формы заявки
 * и формы «Свой груз» на экране плана (`RequestFieldset`).
 */
export interface RequestFieldsValues {
  recipient_unit: string
  cargo_name: string
  cargo_kind: CargoKind
  units: string
  weight_kg: string
  divisible: boolean
  priority: RequestPriority | null
  reason: string
  causes_downtime: boolean
  /** Ставка ₽/мин; пусто — «неизвестна». */
  rate: string
  ready_time: string
  ready_date: string
  deadline_time: string
  deadline_date: string
}

export interface RequestFormValues extends RequestFieldsValues {
  origin_id: string
  destination_id: string
}

export type RequestFieldsField = keyof RequestFieldsValues
export type RequestFormField = keyof RequestFormValues

/** Порядок полей без точек (как в `RequestFieldset`): фокус уходит на первое ошибочное. */
export const REQUEST_FIELDS_ORDER: readonly RequestFieldsField[] = [
  'recipient_unit',
  'cargo_name',
  'cargo_kind',
  'units',
  'weight_kg',
  'divisible',
  'priority',
  'reason',
  'causes_downtime',
  'rate',
  'ready_time',
  'ready_date',
  'deadline_time',
  'deadline_date',
]

/** Порядок полей формы заявки: точки, затем остальные. */
export const FIELD_ORDER: readonly RequestFormField[] = ['origin_id', 'destination_id', ...REQUEST_FIELDS_ORDER]

export type FormErrors = Partial<Record<RequestFormField, string>>
export type FieldsErrors = Partial<Record<RequestFieldsField, string>>

export const SCENARIO_OFFSET_MIN = 540

// ── Значения по умолчанию ────────────────────────────────────────────────

/**
 * Новая заявка: готовность — часы сценария (время и дата), срок — та же дата, время вводит оператор.
 * Срок не подставляется: «Доставить до» — решение оператора, а прибавлять к часам во frontend нельзя.
 */
export function emptyFormValues(clock: Pick<Clock, 'now_at'> | null | undefined, preset?: Partial<RequestFormValues>): RequestFormValues {
  return { origin_id: '', destination_id: '', ...emptyRequestFields(clock), ...preset }
}

/** Поля без точек по умолчанию — те же правила, что у новой заявки (`emptyFormValues`). */
export function emptyRequestFields(
  clock: Pick<Clock, 'now_at'> | null | undefined,
  preset?: Partial<RequestFieldsValues>,
): RequestFieldsValues {
  const now = splitAt(clock?.now_at)
  return {
    recipient_unit: '',
    cargo_name: '',
    cargo_kind: 'part',
    units: '1',
    weight_kg: '',
    divisible: false,
    priority: null,
    reason: '',
    causes_downtime: false,
    rate: '',
    ready_time: now?.time ?? '',
    ready_date: now?.date ?? '',
    deadline_time: '',
    deadline_date: now?.date ?? '',
    ...preset,
  }
}

/** Число в поле ввода: запятая — десятичный разделитель. */
function numberText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value).replace('.', ',') : ''
}

/** Изменение заявки: поля из записи; время и дата — по смещению из строки. */
export function formValuesFromRequest(r: RequestRow): RequestFormValues {
  const ready = splitAt(r.ready_at)
  const deadline = splitAt(r.deadline_at)
  return {
    origin_id: r.origin_id,
    destination_id: r.destination_id,
    recipient_unit: r.recipient_unit ?? '',
    cargo_name: r.cargo.name,
    cargo_kind: r.cargo.kind,
    units: String(r.cargo.units),
    weight_kg: numberText(r.cargo.weight_kg),
    divisible: r.cargo.divisible,
    priority: r.priority,
    reason: r.reason ?? '',
    causes_downtime: r.causes_downtime,
    rate: numberText(r.downtime_rate_rub_per_min),
    ready_time: ready?.time ?? '',
    ready_date: ready?.date ?? '',
    deadline_time: deadline?.time ?? '',
    deadline_date: deadline?.date ?? '',
  }
}

// ── Проверка ─────────────────────────────────────────────────────────────

export const MESSAGES = {
  origin: 'Укажите пункт отправления',
  destination: 'Укажите пункт назначения',
  samePoints: 'Отправитель и получатель должны различаться',
  cargoName: 'Укажите название груза',
  unitsEmpty: 'Укажите количество мест',
  units: 'Количество — целое число от 1',
  weightEmpty: 'Укажите вес груза',
  notNumber: 'Введите число',
  weight: 'Вес должен быть больше нуля',
  priority: 'Выберите приоритет',
  reason: 'Укажите причину аварийной заявки',
  rate: 'Ставка не может быть отрицательной',
  readyTime: 'Укажите время готовности в формате ЧЧ:ММ',
  deadlineTime: 'Укажите время в формате ЧЧ:ММ',
  date: 'Укажите дату',
  order: 'Срок доставки должен быть позже готовности',
} as const

/** Проверка значений формы. Пустой результат — можно отправлять. */
export function validateRequestForm(v: RequestFormValues, offsetMin = SCENARIO_OFFSET_MIN): FormErrors {
  const e: FormErrors = {}
  if (!v.origin_id) e.origin_id = MESSAGES.origin
  if (!v.destination_id) e.destination_id = MESSAGES.destination
  else if (v.origin_id && v.origin_id === v.destination_id) e.destination_id = MESSAGES.samePoints
  return { ...e, ...validateRequestFields(v, offsetMin) }
}

/** Проверка полей без точек (груз, срочность, время). Пустой результат — можно отправлять. */
export function validateRequestFields(v: RequestFieldsValues, offsetMin = SCENARIO_OFFSET_MIN): FieldsErrors {
  const e: FieldsErrors = {}
  if (!v.cargo_name.trim()) e.cargo_name = MESSAGES.cargoName

  const units = parseDecimalInput(v.units)
  if (units === null) e.units = MESSAGES.unitsEmpty
  else if (!Number.isInteger(units) || units < 1) e.units = MESSAGES.units

  const weight = parseDecimalInput(v.weight_kg)
  if (weight === null) e.weight_kg = MESSAGES.weightEmpty
  else if (Number.isNaN(weight)) e.weight_kg = MESSAGES.notNumber
  else if (weight <= 0) e.weight_kg = MESSAGES.weight

  if (!v.priority) e.priority = MESSAGES.priority
  else if (v.priority === 'emergency' && !v.reason.trim()) e.reason = MESSAGES.reason

  if (v.causes_downtime) {
    const rate = parseDecimalInput(v.rate)
    if (rate !== null && Number.isNaN(rate)) e.rate = MESSAGES.notNumber
    else if (rate !== null && rate < 0) e.rate = MESSAGES.rate
  }

  if (!normalizeTimeInput(v.ready_time)) e.ready_time = MESSAGES.readyTime
  if (!isValidDate(v.ready_date)) e.ready_date = MESSAGES.date
  if (!normalizeTimeInput(v.deadline_time)) e.deadline_time = MESSAGES.deadlineTime
  if (!isValidDate(v.deadline_date)) e.deadline_date = MESSAGES.date

  if (!e.ready_time && !e.ready_date && !e.deadline_time && !e.deadline_date) {
    const ready = buildAt(v.ready_date, v.ready_time, offsetMin)
    const deadline = buildAt(v.deadline_date, v.deadline_time, offsetMin)
    if (isLaterAt(deadline, ready) === false) e.deadline_time = MESSAGES.order
  }
  return e
}

/** Первое ошибочное поле в порядке формы. */
export function firstErrorField(errors: FormErrors): RequestFormField | null {
  return FIELD_ORDER.find((f) => errors[f]) ?? null
}

/**
 * Ошибки полей → объект ошибок react-hook-form (для своего `resolver`).
 * `namePrefix` — если поля лежат во вложенном объекте формы, например `'manual.'`.
 */
export function toFormErrorsObject(errors: FormErrors, namePrefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const parts = namePrefix.split('.').filter(Boolean)
  let target = out
  for (const p of parts) target = (target[p] ??= {}) as Record<string, unknown>
  for (const [k, message] of Object.entries(errors)) if (message) target[k] = { type: 'validate', message }
  return out
}

/** Id элемента поля в `RequestFieldset` / форме заявки. */
export const requestFieldId = (idPrefix: string, field: RequestFormField): string => `${idPrefix}-${field}`

/**
 * Фокус на первое ошибочное поле (в порядке формы) внутри `root`. Если элемент с id поля — обёртка
 * (приоритет, флажок, переключатель), фокус уходит на выбранную кнопку или поле внутри.
 */
export function focusFirstRequestError(errors: FormErrors, idPrefix: string, root?: ParentNode | null): void {
  const first = firstErrorField(errors)
  if (!first) return
  requestAnimationFrame(() => {
    const scope = root ?? document
    const el = scope.querySelector<HTMLElement>(`#${CSS.escape(requestFieldId(idPrefix, first))}`)
    if (!el) return
    const target = el.matches('input,button,select,textarea')
      ? el
      : el.querySelector<HTMLElement>('[role=radio][data-state=checked], input, button, [tabindex]')
    target?.focus()
  })
}

// ── Тело запроса ─────────────────────────────────────────────────────────

/** Значения формы → `RequestCreate`. Вызывать после успешной проверки. */
export function toCreatePayload(v: RequestFormValues, offsetMin = SCENARIO_OFFSET_MIN): RequestCreate {
  return { origin_id: v.origin_id, destination_id: v.destination_id, ...toManualReturnPayload(v, offsetMin) }
}

/**
 * Поля без точек → `ManualReturn` (свой груз обратного рейса). Вызывать после `validateRequestFields`.
 * Тело плана: `return_choice: { kind: 'manual', request: toManualReturnPayload(values) }`.
 */
export function toManualReturnPayload(v: RequestFieldsValues, offsetMin = SCENARIO_OFFSET_MIN): ManualReturn {
  const rate = v.causes_downtime ? parseDecimalInput(v.rate) : null
  return {
    recipient_unit: v.recipient_unit.trim() || null,
    cargo: {
      name: v.cargo_name.trim(),
      kind: v.cargo_kind,
      units: parseDecimalInput(v.units) ?? Number.NaN,
      weight_kg: parseDecimalInput(v.weight_kg) ?? Number.NaN,
      divisible: v.divisible,
    },
    ready_at: buildAt(v.ready_date, v.ready_time, offsetMin) ?? '',
    deadline_at: buildAt(v.deadline_date, v.deadline_time, offsetMin) ?? '',
    priority: v.priority ?? 'routine',
    reason: v.reason.trim() || null,
    causes_downtime: v.causes_downtime,
    // Ставка неизвестна — явный null; без простоя — тоже null (§15.3).
    downtime_rate_rub_per_min: rate === null || Number.isNaN(rate) ? null : rate,
  }
}

/** Какие ключи тела `PATCH` затрагивает поле формы. Груз заменяется целиком (§15.3). */
const PATCH_KEYS: Record<RequestFormField, readonly (keyof RequestCreate)[]> = {
  origin_id: ['origin_id'],
  destination_id: ['destination_id'],
  recipient_unit: ['recipient_unit'],
  cargo_name: ['cargo'],
  cargo_kind: ['cargo'],
  units: ['cargo'],
  weight_kg: ['cargo'],
  divisible: ['cargo'],
  priority: ['priority'],
  reason: ['reason'],
  causes_downtime: ['causes_downtime', 'downtime_rate_rub_per_min'],
  rate: ['causes_downtime', 'downtime_rate_rub_per_min'],
  ready_time: ['ready_at'],
  ready_date: ['ready_at'],
  deadline_time: ['deadline_at'],
  deadline_date: ['deadline_at'],
}

/**
 * Значения формы → `RequestUpdate` с ожидаемой версией записи.
 * `changed` — изменённые поля формы: в тело идут только они (непереданное сервер не меняет),
 * поэтому после «Обновить» правки из другой вкладки в нетронутых полях не затираются.
 * Без `changed` — все поля.
 */
export function toUpdatePayload(
  v: RequestFormValues,
  expectedVersion: number,
  offsetMin = SCENARIO_OFFSET_MIN,
  changed?: readonly RequestFormField[],
): RequestUpdate {
  const full = toCreatePayload(v, offsetMin)
  if (!changed) return { expected_version: expectedVersion, ...full }
  const keys = new Set(changed.flatMap((f) => PATCH_KEYS[f]))
  const out: RequestUpdate = { expected_version: expectedVersion }
  for (const k of keys) (out as Record<string, unknown>)[k] = full[k]
  return out
}

// ── Ошибки сервера ───────────────────────────────────────────────────────

const SERVER_PATH: Record<string, RequestFormField> = {
  origin_id: 'origin_id',
  destination_id: 'destination_id',
  recipient_unit: 'recipient_unit',
  cargo: 'cargo_name',
  'cargo.name': 'cargo_name',
  'cargo.kind': 'cargo_kind',
  'cargo.units': 'units',
  'cargo.weight_kg': 'weight_kg',
  'cargo.divisible': 'divisible',
  priority: 'priority',
  reason: 'reason',
  causes_downtime: 'causes_downtime',
  downtime_rate_rub_per_min: 'rate',
  ready_at: 'ready_time',
  deadline_at: 'deadline_time',
}

/** Префикс путей ошибок своего груза в ответе 422 на план (`POST /api/plans/preview`, `POST /api/plans`). */
export const MANUAL_RETURN_ERROR_PREFIX = 'return_choice.manual.request.'

/**
 * `fields[].path` ответа 422 → ошибки полей формы. Пути без поля на форме (например, `expected_version`)
 * возвращаются в `other`, чтобы показать их плашкой, а не потерять.
 * `prefix` — часть пути до полей заявки, например `MANUAL_RETURN_ERROR_PREFIX`: пути с ним
 * сопоставляются без него, пути без него уходят в `other`.
 */
export function mapServerFieldErrors(
  fields: readonly { path: string; message: string }[],
  prefix = '',
): {
  errors: FormErrors
  other: string[]
} {
  const errors: FormErrors = {}
  const other: string[] = []
  for (const f of fields) {
    let path = f.path.replace(/^body\./, '')
    let field: RequestFormField | undefined
    if (!prefix) field = SERVER_PATH[path]
    else if (path.startsWith(prefix)) {
      path = path.slice(prefix.length)
      field = SERVER_PATH[path]
    }
    if (field) {
      if (!errors[field]) errors[field] = f.message
    } else if (!other.includes(f.message)) {
      other.push(f.message)
    }
  }
  return { errors, other }
}
