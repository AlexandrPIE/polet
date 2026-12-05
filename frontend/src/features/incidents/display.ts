/**
 * Подписи и форма исправления полей происшествия. Без расчётов: только текст и сборка правки для сервера.
 * Время — строки ISO со смещением сценария (`+09:00`), разбор и сборка — features/requests/time.ts.
 */
import type { Point } from '@/api/queries'
import { CARGO_KIND_TEXT, formatPlaces, pointName } from '@/features/requests/display'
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
  'units',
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
  units: 'Мест',
  weight_kg: 'Общий вес',
  divisible: 'Можно делить',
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
    case 'units':
      return formatPlaces(v as number)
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
  units: string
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
    units: numText(f.units.value),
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

  if (changed('units')) {
    if (!form.units.trim()) patch.units = null
    else {
      const n = parseDecimalInput(form.units)
      if (n === null || !Number.isInteger(n) || n < 1) errors.units = 'Целое число мест, не меньше 1'
      else patch.units = n
    }
  }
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
