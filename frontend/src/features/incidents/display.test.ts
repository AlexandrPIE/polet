import { describe, expect, it } from 'vitest'
import type { IncidentFields } from './api'
import { buildPatch, fieldValueText, formFromFields } from './display'

const empty = { source: null, evidence: null, note: null, value: null }

function fields(over: Partial<Record<keyof IncidentFields, unknown>> = {}): IncidentFields {
  const base: Record<string, unknown> = {
    what_happened: empty,
    site_id: empty,
    origin_id: empty,
    cargo_name: empty,
    cargo_kind: empty,
    units: empty,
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
    const form = { ...formFromFields(f), weight_kg: 'много', units: '1,5', ready_time: '25:00', ready_date: '2026-12-05' }
    const r = buildPatch(form, f, 540)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['ready_time', 'units', 'weight_kg'])
  })

  it('пустое значение показывается как «Нет данных»', () => {
    expect(fieldValueText(fields(), 'weight_kg', [])).toBe('Нет данных')
    expect(fieldValueText(fields({ divisible: { ...empty, value: false, source: 'derived' } }), 'divisible', [])).toBe('Нет')
  })
})
