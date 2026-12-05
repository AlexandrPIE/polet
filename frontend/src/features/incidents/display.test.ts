import { describe, expect, it } from 'vitest'
import type { IncidentFields } from './api'
import type { Point } from '@/api/queries'
import { buildPatch, clarifyAnswer, clarifyQuestions, fieldValueText, formFromFields, type ClarifyContext } from './display'

const empty = { source: null, evidence: null, note: null, value: null }

function fields(over: Partial<Record<keyof IncidentFields, unknown>> = {}): IncidentFields {
  const base: Record<string, unknown> = {
    what_happened: empty,
    site_id: empty,
    origin_id: empty,
    cargo_name: empty,
    cargo_kind: empty,
    weight_kg: empty,
    divisible: empty,
    ready_at: { ...empty, assumed_date: false },
    deadline_at: { ...empty, assumed_date: false },
    priority: empty,
    causes_downtime: empty,
    downtime_rate_rub_per_min: empty,
    return_cargo: empty,
  }
  return { ...base, ...over } as unknown as IncidentFields
}

describe('правка сведений происшествия', () => {
  it('без изменений — пустая правка', () => {
    const f = fields({ weight_kg: { ...empty, value: 18, source: 'user_message' } })
    const r = buildPatch(formFromFields(f), f, 540)
    expect(r).toEqual({ ok: true, patch: {} })
  })

  it('отправляются только изменённые поля; время — со смещением сценария, без часового пояса браузера', () => {
    const f = fields({
      deadline_at: { ...empty, value: '2026-12-05T14:00:00+09:00', assumed_date: true, source: 'user_message' },
    })
    const form = { ...formFromFields(f), deadline_date: '2026-12-06', weight_kg: '18,5', divisible: 'no' as const }
    const r = buildPatch(form, f, 540)
    expect(r).toEqual({ ok: true, patch: { deadline_at: '2026-12-06T14:00:00+09:00', weight_kg: 18.5, divisible: false } })
  })

  it('неверный ввод не превращается в ноль или значение по умолчанию', () => {
    const f = fields()
    const form = { ...formFromFields(f), weight_kg: 'много', ready_time: '25:00', ready_date: '2026-12-05' }
    const r = buildPatch(form, f, 540)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['ready_time', 'weight_kg'])
  })

  it('пустое значение показывается как «Нет данных»', () => {
    expect(fieldValueText(fields(), 'weight_kg', [])).toBe('Нет данных')
    expect(fieldValueText(fields({ divisible: { ...empty, value: false, source: 'derived' } }), 'divisible', [])).toBe('Нет')
  })
})

describe('уточнение по одному полю', () => {
  const points = [
    { id: 'base', name: 'База снабжения', role: 'base' },
    { id: 'north', name: 'Площадка «Северная»', role: 'site' },
  ] as unknown as Point[]
  const ctx = (f: IncidentFields): ClarifyContext => ({ fields: f, points, clockAt: '2026-12-05T09:00:00+09:00', offsetMin: 540 })

  it('вопросы — в порядке сервера, без неизвестных полей и повторов', () => {
    const missing = [
      { field: 'weight_kg', reason: 'Не указано' },
      { field: 'origin_id', reason: 'Не указано' },
      { field: 'weight_kg', reason: 'Не указано' },
      { field: 'unknown_field', reason: 'Не указано' },
    ]
    const qs = clarifyQuestions(missing, ctx(fields()))
    expect(qs.map((q) => q.field)).toEqual(['weight_kg', 'origin_id'])
    expect(qs[0]).toMatchObject({ kind: 'number', unit: 'кг', initial: '', suggestedText: null })
    expect(qs[1]!.options.map((o) => o.value)).toEqual(['base', 'north'])
  })

  it('предположение модели — первым вариантом с пометкой', () => {
    const f = fields({ origin_id: { ...empty, value: 'north', source: 'model_suggestion' } })
    const [q] = clarifyQuestions([{ field: 'origin_id', reason: 'Предположение модели — подтвердите или исправьте' }], ctx(f))
    expect(q!.options[0]).toMatchObject({ value: 'north', suggested: true })
    expect(q!.suggestedText).toBe('Площадка «Северная»')
  })

  it('ответ — правка из одного поля; время — по дате часов сценария и со смещением сценария', () => {
    const f = fields()
    expect(clarifyAnswer('origin_id', 'base', ctx(f))).toEqual({ ok: true, patch: { origin_id: 'base' } })
    expect(clarifyAnswer('causes_downtime', 'no', ctx(f))).toEqual({ ok: true, patch: { causes_downtime: false } })
    expect(clarifyAnswer('weight_kg', '18,5', ctx(f))).toEqual({ ok: true, patch: { weight_kg: 18.5 } })
    expect(clarifyAnswer('deadline_at', '14:00', ctx(f))).toEqual({ ok: true, patch: { deadline_at: '2026-12-05T14:00:00+09:00' } })
    const later = fields({ deadline_at: { ...empty, value: '2026-12-06T10:00:00+09:00', assumed_date: false, source: 'model_suggestion' } })
    expect(clarifyAnswer('deadline_at', '9:30', ctx(later))).toEqual({ ok: true, patch: { deadline_at: '2026-12-06T09:30:00+09:00' } })
  })

  it('пустой или неверный ответ не отправляется и не становится нулём', () => {
    const f = fields()
    expect(clarifyAnswer('weight_kg', '', ctx(f)).ok).toBe(false)
    expect(clarifyAnswer('weight_kg', '0', ctx(f)).ok).toBe(false)
    expect(clarifyAnswer('weight_kg', 'много', ctx(f)).ok).toBe(false)
    expect(clarifyAnswer('ready_at', '25:00', ctx(f)).ok).toBe(false)
  })
})
