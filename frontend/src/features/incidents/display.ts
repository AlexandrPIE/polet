/**
 * Подписи и форма исправления полей происшествия. Без расчётов: только текст и сборка правки для сервера.
 * Время — строки ISO со смещением сценария (`+09:00`), разбор и сборка — features/requests/time.ts.
 */
import type { Point } from '@/api/queries'
import { CARGO_KIND_TEXT, pointName, PRIORITY_HINT, PRIORITY_ORDER } from '@/features/requests/display'
import { buildAt, splitAt } from '@/features/requests/time'
import { formatAtDate, formatMass, formatRubPerMin, NO_DATA } from '@/shared/lib/format'
import { parseDecimalInput } from '@/shared/lib/number-input'
import { PRIORITY_TEXT } from '@/shared/ui'
import type { IncidentFields, IncidentFieldSource, IncidentFieldsPatch } from './api'

export type FieldKey = keyof IncidentFields

export const FIELD_ORDER: readonly FieldKey[] = [
  'what_happened',
  'site_id',
  'origin_id',
  'cargo_name',
  'cargo_kind',
  'weight_kg',
  'divisible',
  'ready_at',
  'deadline_at',
  'priority',
  'causes_downtime',
  'downtime_rate_rub_per_min',
  'return_cargo',
]

export const FIELD_LABEL: Record<FieldKey, string> = {
  what_happened: 'Что случилось',
  site_id: 'Площадка (куда)',
  origin_id: 'Откуда',
  cargo_name: 'Груз',
  cargo_kind: 'Вид груза',
  weight_kg: 'Общий вес',
  divisible: 'Можно частями',
  ready_at: 'Груз готов',
  deadline_at: 'Нужен к',
  priority: 'Приоритет',
  causes_downtime: 'Есть простой',
  downtime_rate_rub_per_min: 'Потери от простоя',
  return_cargo: 'Обратный груз',
}

export const SOURCE_TEXT: Record<IncidentFieldSource, string> = {
  user_message: 'Из сообщения',
  model_suggestion: 'Предположение DeepSeek',
  human_confirmed: 'Подтверждено',
  derived: 'По правилу',
}

export const SOURCE_HINT: Record<IncidentFieldSource, string> = {
  user_message: 'Значение есть в тексте сообщения пользователя',
  model_suggestion: 'Предположение модели — не подтверждено человеком',
  human_confirmed: 'Значение введено или подтверждено человеком',
  derived: 'Выведено сервером по правилу из других полей',
}

const yesNo = (v: boolean) => (v ? 'Да' : 'Нет')

/** Значение поля текстом; нет значения — «Нет данных». */
export function fieldValueText(fields: IncidentFields, key: FieldKey, points: readonly Point[] | undefined): string {
  const f = fields[key]
  const v = f.value
  if (v === null || v === undefined || v === '') return NO_DATA
  switch (key) {
    case 'site_id':
    case 'origin_id':
      return pointName(points, v as string)
    case 'cargo_kind':
      return CARGO_KIND_TEXT[v as keyof typeof CARGO_KIND_TEXT] ?? String(v)
    case 'weight_kg':
      return formatMass(v as number)
    case 'divisible':
    case 'causes_downtime':
      return yesNo(v as boolean)
    case 'ready_at':
    case 'deadline_at':
      return formatAtDate(v as string)
    case 'priority':
      return PRIORITY_TEXT[v as keyof typeof PRIORITY_TEXT] ?? String(v)
    case 'downtime_rate_rub_per_min':
      return formatRubPerMin(v as number)
    default:
      return String(v)
  }
}

// ── Форма исправления ────────────────────────────────────────────────────

/** Значения формы — строки, как в полях ввода. Пусто — «нет значения», не ноль. */
export interface IncidentForm {
  what_happened: string
  site_id: string
  origin_id: string
  cargo_name: string
  cargo_kind: string
  weight_kg: string
  divisible: '' | 'yes' | 'no'
  ready_date: string
  ready_time: string
  deadline_date: string
  deadline_time: string
  priority: string
  causes_downtime: '' | 'yes' | 'no'
  downtime_rate_rub_per_min: string
  return_cargo: string
}

const boolText = (v: boolean | null): '' | 'yes' | 'no' => (v === null ? '' : v ? 'yes' : 'no')
const numText = (v: number | null): string => (v === null ? '' : String(v).replace('.', ','))

export function formFromFields(f: IncidentFields): IncidentForm {
  const ready = splitAt(f.ready_at.value)
  const deadline = splitAt(f.deadline_at.value)
  return {
    what_happened: f.what_happened.value ?? '',
    site_id: f.site_id.value ?? '',
    origin_id: f.origin_id.value ?? '',
    cargo_name: f.cargo_name.value ?? '',
    cargo_kind: f.cargo_kind.value ?? '',
    weight_kg: numText(f.weight_kg.value),
    divisible: boolText(f.divisible.value),
    ready_date: ready?.date ?? '',
    ready_time: ready?.time ?? '',
    deadline_date: deadline?.date ?? '',
    deadline_time: deadline?.time ?? '',
    priority: f.priority.value ?? '',
    causes_downtime: boolText(f.causes_downtime.value),
    downtime_rate_rub_per_min: numText(f.downtime_rate_rub_per_min.value),
    return_cargo: f.return_cargo.value ?? '',
  }
}

export type PatchResult = { ok: true; patch: IncidentFieldsPatch } | { ok: false; errors: Partial<Record<keyof IncidentForm, string>> }

/**
 * Правка для `PATCH /incidents/{id}/fields`: только изменённые поля (каждое станет «подтверждено человеком»).
 * Пустое поле, у которого было значение, — `null` (стереть).
 */
export function buildPatch(form: IncidentForm, fields: IncidentFields, offsetMin: number): PatchResult {
  const before = formFromFields(fields)
  const errors: Partial<Record<keyof IncidentForm, string>> = {}
  const patch: IncidentFieldsPatch = {}
  const changed = (k: keyof IncidentForm) => form[k].trim() !== before[k].trim()
  const text = (k: 'what_happened' | 'cargo_name' | 'return_cargo') => {
    if (changed(k)) patch[k] = form[k].trim() || null
  }
  text('what_happened')
  text('cargo_name')
  text('return_cargo')
  for (const k of ['site_id', 'origin_id'] as const) if (changed(k)) patch[k] = form[k] || null
  if (changed('cargo_kind')) patch.cargo_kind = (form.cargo_kind || null) as IncidentFieldsPatch['cargo_kind']
  if (changed('priority')) patch.priority = (form.priority || null) as IncidentFieldsPatch['priority']
  for (const k of ['divisible', 'causes_downtime'] as const) if (changed(k)) patch[k] = form[k] === '' ? null : form[k] === 'yes'

  if (changed('weight_kg')) {
    if (!form.weight_kg.trim()) patch.weight_kg = null
    else {
      const n = parseDecimalInput(form.weight_kg)
      if (n === null || !Number.isFinite(n) || n <= 0) errors.weight_kg = 'Вес больше нуля, в килограммах'
      else patch.weight_kg = n
    }
  }
  if (changed('downtime_rate_rub_per_min')) {
    if (!form.downtime_rate_rub_per_min.trim()) patch.downtime_rate_rub_per_min = null
    else {
      const n = parseDecimalInput(form.downtime_rate_rub_per_min)
      if (n === null || !Number.isFinite(n) || n <= 0) errors.downtime_rate_rub_per_min = 'Ставка больше нуля, ₽ за минуту'
      else patch.downtime_rate_rub_per_min = n
    }
  }
  for (const [key, date, time] of [
    ['ready_at', 'ready_date', 'ready_time'],
    ['deadline_at', 'deadline_date', 'deadline_time'],
  ] as const) {
    if (!changed(date) && !changed(time)) continue
    if (!form[date].trim() && !form[time].trim()) {
      patch[key] = null
      continue
    }
    const at = buildAt(form[date], form[time], offsetMin)
    if (at === null) errors[time] = 'Дата ГГГГ-ММ-ДД и время ЧЧ:ММ'
    else patch[key] = at
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, patch }
}

// ── Уточнение по одному полю (строка ввода в режиме вопроса) ─────────────

/** Вопрос к недостающему полю — как его задаёт строка ввода. */
export const QUESTION_TEXT: Record<FieldKey, string> = {
  what_happened: 'Что случилось?',
  site_id: 'Куда доставить груз?',
  origin_id: 'Откуда забрать груз?',
  cargo_name: 'Что нужно доставить?',
  cargo_kind: 'Какой это груз?',
  weight_kg: 'Сколько весит груз (всего)?',
  divisible: 'Груз можно разделить на несколько рейсов?',
  ready_at: 'Когда груз будет готов к отправке?',
  deadline_at: 'К какому времени груз нужен?',
  priority: 'Насколько срочно?',
  causes_downtime: 'Оборудование простаивает, пока ждёт груз?',
  downtime_rate_rub_per_min: 'Сколько стоит минута простоя?',
  return_cargo: 'Есть ли обратный груз?',
}

export type ClarifyKind = 'choice' | 'number' | 'time' | 'text'

export interface ClarifyOption {
  value: string
  label: string
  hint?: string
  /** Это значение DeepSeek предположил, но человек его ещё не подтвердил. */
  suggested?: boolean
}

export interface ClarifyQuestion {
  field: FieldKey
  question: string
  kind: ClarifyKind
  /** Почему спрашиваем — от сервера («Не указано», «Предположение модели…»). */
  reason: string
  options: ClarifyOption[]
  /** Начальное значение поля ввода (предположение модели); пусто — нет. */
  initial: string
  /** Предположение модели текстом, если есть. */
  suggestedText: string | null
  unit?: string
  placeholder?: string
}

export interface ClarifyContext {
  fields: IncidentFields
  points: readonly Point[] | undefined
  /** Часы сценария, ISO со смещением. */
  clockAt: string
  offsetMin: number
}

const isFieldKey = (k: string): k is FieldKey => (FIELD_ORDER as readonly string[]).includes(k)

const KIND: Record<FieldKey, ClarifyKind> = {
  what_happened: 'text',
  site_id: 'choice',
  origin_id: 'choice',
  cargo_name: 'text',
  cargo_kind: 'choice',
  weight_kg: 'number',
  divisible: 'choice',
  ready_at: 'time',
  deadline_at: 'time',
  priority: 'choice',
  causes_downtime: 'choice',
  downtime_rate_rub_per_min: 'number',
  return_cargo: 'text',
}

const YES_NO_OPTIONS: Record<'divisible' | 'causes_downtime', ClarifyOption[]> = {
  divisible: [
    { value: 'yes', label: 'Да, можно частями', hint: 'Тяжёлый груз поделят по весу на несколько рейсов' },
    { value: 'no', label: 'Нет, только целиком' },
  ],
  causes_downtime: [
    { value: 'yes', label: 'Да, есть простой', hint: 'Потери считаются, пока груз не доставлен' },
    { value: 'no', label: 'Нет, работа идёт' },
  ],
}

function baseOptions(key: FieldKey, points: readonly Point[] | undefined, clockAt: string): ClarifyOption[] {
  switch (key) {
    case 'site_id':
    case 'origin_id':
      return (points ?? []).map((p) => ({ value: p.id, label: p.name }))
    case 'cargo_kind':
      return Object.entries(CARGO_KIND_TEXT).map(([value, label]) => ({ value, label }))
    case 'priority':
      return PRIORITY_ORDER.map((p) => ({ value: p, label: PRIORITY_TEXT[p], hint: PRIORITY_HINT[p] }))
    case 'divisible':
    case 'causes_downtime':
      return YES_NO_OPTIONS[key]
    case 'ready_at': {
      const now = splitAt(clockAt)?.time
      return now ? [{ value: now, label: `Уже готов — ${now}`, hint: 'По часам сценария' }] : []
    }
    default:
      return []
  }
}

/** Текущее (неподтверждённое) значение поля как строка ввода. */
function initialText(key: FieldKey, fields: IncidentFields): string {
  const form = formFromFields(fields)
  if (key === 'ready_at') return form.ready_time
  if (key === 'deadline_at') return form.deadline_time
  return form[key]
}

/**
 * Вопросы по недостающим сведениям в порядке сервера (`detail.missing`).
 * Предположение модели, если есть, — первым вариантом с пометкой: его можно подтвердить одним нажатием.
 */
export function clarifyQuestions(missing: readonly { field: string; reason: string }[], ctx: ClarifyContext): ClarifyQuestion[] {
  const seen = new Set<string>()
  const out: ClarifyQuestion[] = []
  for (const m of missing) {
    if (!isFieldKey(m.field) || seen.has(m.field)) continue
    seen.add(m.field)
    const key = m.field
    const kind = KIND[key]
    const value = ctx.fields[key].value
    const has = value !== null && value !== undefined && value !== ''
    const initial = has ? initialText(key, ctx.fields) : ''
    let options = baseOptions(key, ctx.points, ctx.clockAt)
    if (kind === 'choice' && has) {
      const i = options.findIndex((o) => o.value === initial)
      if (i >= 0) options = [{ ...options[i]!, suggested: true }, ...options.slice(0, i), ...options.slice(i + 1)]
    }
    out.push({
      field: key,
      question: QUESTION_TEXT[key],
      kind,
      reason: m.reason,
      options,
      initial: kind === 'choice' ? '' : initial,
      suggestedText: has ? fieldValueText(ctx.fields, key, ctx.points) : null,
      unit: key === 'weight_kg' ? 'кг' : key === 'downtime_rate_rub_per_min' ? '₽ за минуту' : undefined,
      placeholder: kind === 'time' ? 'ЧЧ:ММ' : key === 'weight_kg' ? 'Например: 18…' : key === 'cargo_name' ? 'Например: муфта насоса…' : undefined,
    })
  }
  return out
}

export type ClarifyAnswer = { ok: true; patch: IncidentFieldsPatch } | { ok: false; error: string }

/**
 * Ответ на один вопрос → правка `PATCH /incidents/{id}/fields` из одного поля (станет «подтверждено человеком»).
 * Время вводится как ЧЧ:ММ; дата — из прежнего значения поля, иначе дата часов сценария.
 */
export function clarifyAnswer(key: FieldKey, raw: string, ctx: ClarifyContext): ClarifyAnswer {
  const v = raw.trim()
  if (!v) return { ok: false, error: 'Введите ответ или нажмите «Пропустить»' }
  switch (KIND[key]) {
    case 'choice':
      if (key === 'divisible' || key === 'causes_downtime') return { ok: true, patch: { [key]: v === 'yes' } }
      return { ok: true, patch: { [key]: v } as IncidentFieldsPatch }
    case 'number': {
      const n = parseDecimalInput(v)
      if (n === null || !Number.isFinite(n) || n <= 0)
        return { ok: false, error: key === 'weight_kg' ? 'Вес больше нуля, в килограммах' : 'Ставка больше нуля, ₽ за минуту' }
      return { ok: true, patch: { [key]: n } }
    }
    case 'time': {
      const date = splitAt(ctx.fields[key as 'ready_at' | 'deadline_at'].value)?.date ?? splitAt(ctx.clockAt)?.date ?? ''
      const at = buildAt(date, v, ctx.offsetMin)
      if (at === null) return { ok: false, error: 'Время в виде ЧЧ:ММ, например 14:00' }
      return { ok: true, patch: { [key]: at } }
    }
    case 'text':
      return { ok: true, patch: { [key]: v.slice(0, key === 'cargo_name' ? 120 : 200) } as IncidentFieldsPatch }
  }
}
