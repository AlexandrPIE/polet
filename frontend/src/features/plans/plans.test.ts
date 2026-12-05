import { beforeEach, describe, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import { useWorkspace } from '@/features/workspace/store'
import { classifyPlanError, requestIdFromMessage } from './conflicts'
import {
  cancelNotes,
  candidateEffect,
  comparisonRows,
  confirmGate,
  diffLine,
  formatSignedDuration,
  latenessLines,
  latenessMark,
  manualReturnRequestId,
  verdictInfo,
} from './display'
import {
  buildPlanConfirm,
  buildPlanSelection,
  defaultPlanScenario,
  manualToFields,
  radioValueOf,
  startAtFromInput,
  syncReturnChoice,
  type ManualReturn,
  type PlanPreview,
  type PlanVariant,
  type PlanVariantSummary,
  type ReturnCandidate,
  type ScenarioParams,
} from './selection'

/** Неразрывные пробелы форматтеров → обычные, чтобы сравнивать строки. */
const plain = (s: string) => s.replace(/ /g, ' ')

const scenario: ScenarioParams = {
  drone_id: 'drone-5',
  weather: {
    preset: 'favorable',
    temperature_c: -12,
    wind_ms: 4,
    precipitation: 'none',
    visibility_m: 10000,
    factors: { drone_speed: 1, car_speed: 1, helicopter_speed: 1, drone_range: 1 },
  } as ScenarioParams['weather'],
  infrastructure: { pad_origin: 'yes', pad_destination: 'yes', charging_base: 'yes', charging_site: 'no', connectivity: 'partial' },
  vehicle_overrides: { drone: null, car: null, helicopter: null },
  drone_route: 'direct',
}

const manual: ManualReturn = {
  recipient_unit: 'Лаборатория',
  cargo: { name: 'Пробы воды', kind: 'sample', units: 1, weight_kg: 1.5, divisible: false },
  ready_at: '2026-12-07T09:00:00+09:00',
  deadline_at: '2026-12-07T11:30:00+09:00',
  priority: 'routine',
  reason: null,
  causes_downtime: false,
  downtime_rate_rub_per_min: null,
}

// ── Сборка выбора ────────────────────────────────────────────────────────

describe('buildPlanSelection', () => {
  const base = { forward: { id: 101, version: 3 }, mode: 'drone' as const, startAt: null, scenario }

  it('без прямой заявки, условий или с незаполненным своим грузом — выбора нет', () => {
    expect(buildPlanSelection({ ...base, forward: null, returnChoice: { kind: 'empty' } })).toBeNull()
    expect(buildPlanSelection({ ...base, scenario: null, returnChoice: { kind: 'empty' } })).toBeNull()
    expect(buildPlanSelection({ ...base, returnChoice: { kind: 'empty' }, manualPending: true })).toBeNull()
  })

  it('порожний возврат и встречная заявка с версией', () => {
    expect(buildPlanSelection({ ...base, returnChoice: { kind: 'empty' } })).toEqual({
      forward: { id: 101, version: 3 },
      return_choice: { kind: 'empty' },
      mode: 'drone',
      start_at: null,
      scenario,
    })
    const extra = { kind: 'request', id: 102, version: 5, junk: true } as unknown as Parameters<typeof buildPlanSelection>[0]['returnChoice']
    expect(buildPlanSelection({ ...base, returnChoice: extra })?.return_choice).toEqual({ kind: 'request', id: 102, version: 5 })
  })

  it('свой груз уходит телом ManualReturn', () => {
    const sel = buildPlanSelection({ ...base, returnChoice: { kind: 'manual', request: manual } })
    expect(sel?.return_choice).toEqual({ kind: 'manual', request: manual })
  })

  it('повторный выбор той же заявки даёт тот же выбор: ничего не накапливается', () => {
    const a = buildPlanSelection({ ...base, returnChoice: { kind: 'request', id: 102, version: 5 } })
    buildPlanSelection({ ...base, returnChoice: { kind: 'empty' } })
    const b = buildPlanSelection({ ...base, returnChoice: { kind: 'request', id: 102, version: 5 } })
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })

  it('тело подтверждения: выбор, ключ, отпечаток и согласие на опоздание', () => {
    const sel = buildPlanSelection({ ...base, returnChoice: { kind: 'empty' } })!
    expect(buildPlanConfirm(sel, { fingerprint: 'f1', idempotencyKey: 'key-12345678', acceptLateness: true })).toEqual({
      ...sel,
      fingerprint: 'f1',
      idempotency_key: 'key-12345678',
      accept_lateness: true,
    })
  })
})

// ── Ключ идемпотентности ─────────────────────────────────────────────────

describe('ключ идемпотентности', () => {
  const initial = useWorkspace.getState()
  beforeEach(() => {
    useWorkspace.setState(initial, true)
    useWorkspace.getState().resetPlan(101)
  })
  const s = () => useWorkspace.getState()

  it('один на неизменное содержимое выбора, новый — при любом изменении', () => {
    s().setPlan({ planScenario: scenario, returnChoice: { kind: 'request', id: 102, version: 5 } })
    const k1 = s().confirmKey
    // Повтор того же выбора (повторное нажатие, повтор после сетевой ошибки) — тот же ключ.
    s().setPlan({ returnChoice: { kind: 'request', id: 102, version: 5 } })
    expect(s().confirmKey).toBe(k1)
    const sel = buildPlanSelection({ forward: { id: 101, version: 3 }, returnChoice: s().returnChoice, mode: s().planMode, startAt: s().startAt, scenario: s().planScenario })!
    const body1 = buildPlanConfirm(sel, { fingerprint: 'f', idempotencyKey: s().confirmKey, acceptLateness: false })
    const body2 = buildPlanConfirm(sel, { fingerprint: 'f', idempotencyKey: s().confirmKey, acceptLateness: false })
    expect(body1).toEqual(body2)
    // Снять и выбрать снова — выбор менялся, ключ новый.
    s().setPlan({ returnChoice: { kind: 'empty' } })
    const k2 = s().confirmKey
    expect(k2).not.toBe(k1)
    s().setPlan({ returnChoice: { kind: 'request', id: 102, version: 5 } })
    expect(s().confirmKey).not.toBe(k2)
    expect(s().confirmKey).not.toBe(k1)
    // Смена транспорта и старта — тоже новый ключ.
    const k3 = s().confirmKey
    s().setPlan({ planMode: 'car' })
    expect(s().confirmKey).not.toBe(k3)
    const k4 = s().confirmKey
    s().setPlan({ startAt: '2026-12-07T09:10:00+09:00' })
    expect(s().confirmKey).not.toBe(k4)
  })
})

// ── Ошибки 409 → действия ────────────────────────────────────────────────

describe('classifyPlanError', () => {
  const err = (status: number, code: ConstructorParameters<typeof ApiError>[0]['code'], message: string, fields: { path: string; message: string }[] = []) =>
    new ApiError({ status, code, message, fields })

  it('устаревший расчёт — «Пересчитать»', () => {
    const a = classifyPlanError(err(409, 'stale_preview', 'Данные изменились, пересчитайте план'))
    expect(a).toMatchObject({ kind: 'stale', title: 'Расчёт устарел', actionLabel: 'Пересчитать' })
  })

  it('конфликт версий — «Обновить»', () => {
    expect(classifyPlanError(err(409, 'version_conflict', 'Версия 4'))).toMatchObject({ kind: 'version', title: 'Заявку изменили', actionLabel: 'Обновить' })
  })

  it('обратная заявка занята — номер из сообщения, «Обновить кандидатов»', () => {
    const msg = 'Заявка № 102 уже назначена другому плану (план № 2). Обновите список кандидатов'
    const a = classifyPlanError(err(409, 'request_unavailable', msg, [{ path: 'return_choice', message: msg }]))
    expect(a).toMatchObject({ kind: 'unavailable', target: 'return', requestId: 102, message: msg, actionLabel: 'Обновить кандидатов' })
    const b = classifyPlanError(err(409, 'request_unavailable', 'Заявка № 101 уже назначена', [{ path: 'body.forward', message: 'x' }]))
    expect(b).toMatchObject({ kind: 'unavailable', target: 'forward', requestId: 101 })
  })

  it('опоздание без согласия — открыть диалог; неподтверждаемый план — причина сервера', () => {
    expect(classifyPlanError(err(409, 'lateness_not_accepted', 'Примите опоздание')).kind).toBe('lateness')
    expect(classifyPlanError(err(409, 'plan_not_confirmable', 'Недостаточно данных: зарядка'))).toMatchObject({
      kind: 'not_confirmable',
      message: 'Недостаточно данных: зарядка',
    })
    expect(classifyPlanError(err(409, 'idempotency_conflict', 'Ключ уже использован.')).kind).toBe('idempotency')
  })

  it('422 своего груза — ошибки у полей формы', () => {
    const a = classifyPlanError(
      err(422, 'validation_error', 'Проверьте поля', [
        { path: 'return_choice.manual.request.cargo.weight_kg', message: 'Вес должен быть больше нуля' },
        { path: 'return_choice.manual.request.deadline_at', message: 'Срок доставки должен быть позже готовности' },
      ]),
    )
    expect(a).toEqual({
      kind: 'manual_fields',
      errors: { weight_kg: 'Вес должен быть больше нуля', deadline_time: 'Срок доставки должен быть позже готовности' },
      other: [],
    })
  })

  it('нет связи — «Повторить»', () => {
    expect(classifyPlanError(err(0, 'network', 'Нет связи с сервером расчётов'))).toMatchObject({ kind: 'network', actionLabel: 'Повторить' })
  })

  it('номер заявки из сообщения', () => {
    expect(requestIdFromMessage('Заявка № 102 уже назначена')).toBe(102)
    expect(requestIdFromMessage('Без номера')).toBeNull()
  })
})

// ── Кандидаты ────────────────────────────────────────────────────────────

const row102 = {
  id: 102,
  version: 5,
  origin_id: 'pad-north',
  destination_id: 'base',
  recipient_unit: 'Лаборатория',
  cargo: { name: 'Пробы нефти', kind: 'sample', units: 1, weight_kg: 2, divisible: false },
  ready_at: '2026-12-07T09:40:00+09:00',
  deadline_at: '2026-12-07T10:15:00+09:00',
} as unknown as ReturnCandidate['request']

const finding = (code: string, severity: string, message: string) =>
  ({ code, severity, message, data: {} }) as unknown as ReturnCandidate['reasons'][number]

describe('тексты вердиктов', () => {
  it('в срок, опоздание, недоступен с причиной', () => {
    expect(verdictInfo({ verdict: 'on_time', late_s: 0, reasons: [] })).toEqual({ label: 'в срок', tone: 'ok', reason: null })
    expect(plain(verdictInfo({ verdict: 'late', late_s: 180, reasons: [] }).label)).toBe('опоздание 3 мин')
    const r = verdictInfo({
      verdict: 'restricted',
      late_s: null,
      reasons: [finding('unit_overweight_return', 'fail', 'Неделимое место обратного груза весит 8 кг при пределе 5 кг')],
    })
    expect(r).toEqual({ label: 'недоступен', tone: 'fail', reason: 'Неделимое место обратного груза весит 8 кг при пределе 5 кг' })
  })

  it('опоздание прямого груза из-за ожидания', () => {
    const v = verdictInfo({ verdict: 'late', late_s: 0, reasons: [] })
    expect(v.label).toBe('опоздание прямого груза')
    expect(v.tone).toBe('risk')
  })

  it('цена решения: погрузка, ожидание, разница со знаком', () => {
    const text = candidateEffect({
      verdict: 'on_time',
      pickup_at: '2026-12-07T09:40:00+09:00',
      wait_s: 599.9999917813975,
      cost_diff_rub: 1299.9999863023286,
      occupancy_diff_s: 779.9999917813975,
    })
    expect(plain(text!)).toBe('погрузка 09:40 · ожидание 10 мин · +1 300 ₽ · +13 мин')
    expect(candidateEffect({ verdict: 'restricted', pickup_at: null, wait_s: null, cost_diff_rub: null, occupancy_diff_s: null })).toBeNull()
  })
})

describe('syncReturnChoice', () => {
  const items = [{ request: { ...row102, version: 7 } }]
  it('обновляет версию выбранной заявки', () => {
    expect(syncReturnChoice({ kind: 'request', id: 102, version: 5 }, items)).toEqual({
      choice: { kind: 'request', id: 102, version: 7 },
      droppedId: null,
    })
  })
  it('пропавшая заявка — порожний возврат', () => {
    expect(syncReturnChoice({ kind: 'request', id: 102, version: 5 }, [])).toEqual({ choice: { kind: 'empty' }, droppedId: 102 })
  })
  it('без изменений — тот же объект', () => {
    const c = { kind: 'request' as const, id: 102, version: 7 }
    expect(syncReturnChoice(c, items).choice).toBe(c)
    const e = { kind: 'empty' as const }
    expect(syncReturnChoice(e, []).choice).toBe(e)
  })
  it('радиогруппа: открытый «Свой груз…» важнее сохранённого выбора', () => {
    expect(radioValueOf({ kind: 'request', id: 102, version: 7 }, false)).toBe('request:102')
    expect(radioValueOf({ kind: 'request', id: 102, version: 7 }, true)).toBe('manual')
    expect(radioValueOf({ kind: 'empty' }, false)).toBe('empty')
  })
})

// ── Сравнение: контрольный сценарий §15.8 ───────────────────────────────

const downtime = { applies: true, duration_min: 30, rate_rub_per_min: 10000, loss_rub: 300000 }
const emptySummary: PlanVariantSummary = {
  cycles_count: 1,
  forward_delivered_at: '2026-12-07T09:30:00+09:00',
  forward_late_s: 0,
  return_wait_s: 0,
  return_wait_from_at: null,
  return_wait_to_at: null,
  site_departure_at: '2026-12-07T09:30:00+09:00',
  return_delivered_at: null,
  return_late_s: null,
  vehicle_free_at: '2026-12-07T09:52:00+09:00',
  cost_total_rub: 5200.000027395342,
  downtime,
  total_with_downtime_rub: 305200.0000273953,
}
const withSummary: PlanVariantSummary = {
  cycles_count: 1,
  forward_delivered_at: '2026-12-07T09:30:00+09:00',
  forward_late_s: 0,
  return_wait_s: 599.9999917813975,
  return_wait_from_at: '2026-12-07T09:30:00+09:00',
  return_wait_to_at: '2026-12-07T09:40:00+09:00',
  site_departure_at: '2026-12-07T09:43:00+09:00',
  return_delivered_at: '2026-12-07T10:03:00+09:00',
  return_late_s: 0,
  vehicle_free_at: '2026-12-07T10:05:00+09:00',
  cost_total_rub: 6500.0000136976705,
  downtime,
  total_with_downtime_rub: 306500.00001369766,
}
const variant = (kind: PlanVariant['kind'], summary: PlanVariantSummary | null, status = 'pass') =>
  ({ kind, summary, result: { vehicles: { drone: { status }, car: { status }, helicopter: { status } } } }) as unknown as PlanVariant

describe('сравнение вариантов', () => {
  it('числа контрольного сценария: оба столбца', () => {
    const rows = comparisonRows({ empty: variant('empty', emptySummary), withReturn: variant('with_return', withSummary), mode: 'drone', returnCargo: row102.cargo })
    const table = Object.fromEntries(rows.map((r) => [r.label, [plain(r.empty.text), plain(r.withReturn!.text)]]))
    expect(table).toEqual({
      Циклов: ['1', '1'],
      'Груз туда передан': ['09:30', '09:30'],
      'Ожидание проб': ['нет', '10 мин · 09:30–09:40'],
      'Отправление с площадки': ['09:30', '09:43'],
      'Пробы переданы': ['Пробы остаются на площадке', '10:03'],
      'Дрон свободен': ['09:52', '10:05'],
      Перевозка: ['5 200 ₽', '6 500 ₽'],
      'Потери от простоя': ['300 000 ₽', '300 000 ₽'],
      'Итого с простоем': ['305 200 ₽', '306 500 ₽'],
    })
  })

  it('строка разницы — из comparison сервера, со знаком; неизвестная — «Нет данных»', () => {
    const c = { cost_diff_rub: 1299.9999863023286, occupancy_diff_s: 779.9999917813975, forward_delivery_diff_s: 0 }
    expect(plain(diffLine(c, row102.cargo, 'drone'))).toBe('Забрать пробы: +1 300 ₽ и +13 мин занятости дрона')
    expect(plain(diffLine({ ...c, cost_diff_rub: null }, row102.cargo, 'drone'))).toBe('Забрать пробы: Нет данных и +13 мин занятости дрона')
  })

  it('вариант без сводки: статус словом, остальное — «Нет данных»', () => {
    const rows = comparisonRows({ empty: variant('empty', null, 'insufficient_data'), withReturn: null, mode: 'drone', returnCargo: null })
    expect(rows[0]!.empty.text).toBe('Недостаточно данных')
    expect(rows[1]!.empty.text).toBe('Нет данных')
    expect(rows[0]!.withReturn).toBeNull()
  })

  it('опоздание — отметкой в ячейке и строкой диалога', () => {
    const late = { ...withSummary, return_late_s: 180 }
    const rows = comparisonRows({ empty: variant('empty', emptySummary), withReturn: variant('with_return', late), mode: 'drone', returnCargo: row102.cargo })
    const ret = rows.find((r) => r.key === 'return')!.withReturn!
    expect(ret.tone).toBe('risk')
    expect(plain(ret.note!)).toBe('опоздание 3 мин')

    const preview = {
      forward: { id: 101, cargo: { name: 'Датчик давления' }, deadline_at: '2026-12-07T09:45:00+09:00' },
      return_request: { ...row102, deadline_at: '2026-12-07T10:00:00+09:00' },
      selection: { return_choice: { kind: 'request', id: 102, version: 5 } },
      variants: { empty: variant('empty', emptySummary), with_return: variant('with_return', late) },
      confirm: { allowed: true, blockers: [], lateness: [{ direction: 'return', request_id: 102, late_s: 180 }], requires_lateness_acceptance: true },
    } as unknown as PlanPreview
    expect(latenessLines(preview).map(plain)).toEqual(['Пробы нефти № 102 — опоздание 3 мин: срок 10:00, передача 10:03'])
  })
})

// ── Кнопка «Подтвердить план» ───────────────────────────────────────────

describe('confirmGate', () => {
  const ok = { confirm: { allowed: true, blockers: [], lateness: [], requires_lateness_acceptance: false } }
  const base = { hasSelection: true, manualPending: false, waiting: false, failed: false, preview: ok }

  it('нет расчёта: свой груз не заполнен, идёт расчёт, ошибка', () => {
    expect(confirmGate({ ...base, manualPending: true, hasSelection: false })).toMatchObject({ enabled: false })
    expect(confirmGate({ ...base, waiting: true })).toEqual({ enabled: false, reason: 'Идёт расчёт…', needsLatenessAcceptance: false })
    expect(confirmGate({ ...base, failed: true }).enabled).toBe(false)
    expect(confirmGate({ ...base, preview: null }).enabled).toBe(false)
  })

  it('заблокировано — причина из confirmability текстом', () => {
    const blocked = {
      confirm: {
        allowed: false,
        blockers: [finding('base_charging_unknown', 'insufficient', '3 цикла: между циклами нужна зарядка на базе, а её наличие неизвестно')],
        lateness: [],
        requires_lateness_acceptance: false,
      },
    }
    expect(confirmGate({ ...base, preview: blocked })).toEqual({
      enabled: false,
      reason: '3 цикла: между циклами нужна зарядка на базе, а её наличие неизвестно',
      needsLatenessAcceptance: false,
    })
  })

  it('разрешено; с опозданием — через согласие', () => {
    expect(confirmGate(base)).toEqual({ enabled: true, reason: null, needsLatenessAcceptance: false })
    const late = { confirm: { ...ok.confirm, requires_lateness_acceptance: true, lateness: [{ direction: 'return' as const, request_id: 102, late_s: 180 }] } }
    expect(confirmGate({ ...base, preview: late })).toMatchObject({ enabled: true, needsLatenessAcceptance: true })
  })
})

// ── Прочее ───────────────────────────────────────────────────────────────

describe('старт и условия по умолчанию', () => {
  it('старт ЧЧ:ММ в дату часов сценария; совпадает с часами — null', () => {
    const clock = '2026-12-07T09:00:00+09:00'
    expect(startAtFromInput('9:00', clock, 540)).toEqual({ ok: true, startAt: null })
    expect(startAtFromInput('09:10', clock, 540)).toEqual({ ok: true, startAt: '2026-12-07T09:10:00+09:00' })
    expect(startAtFromInput('25:00', clock, 540).ok).toBe(false)
  })

  it('условия по умолчанию — как на сервере', () => {
    const reference = {
      defaults: { plan_drone_id: 'drone-5', weather_preset: 'favorable' },
      weather_presets: [{ id: 'favorable', weather: { ...scenario.weather, preset: 'favorable' } }],
      points: [
        { id: 'base', pad: 'yes', charging: 'yes' },
        { id: 'pad-north', pad: 'yes', charging: 'no' },
      ],
    } as unknown as Parameters<typeof defaultPlanScenario>[0]
    const air = { origin_id: 'base', destination_id: 'pad-north', default_connectivity: 'partial' as const }
    expect(defaultPlanScenario(reference, 'base', 'pad-north', air)).toEqual(scenario)
    expect(defaultPlanScenario(reference, 'base', 'pad-north', null)).toBeNull()
    // Прямой пересекает зону без связи — по умолчанию обход, связь по нему
    const withDetour = { ...air, detour: { ...air, default_connectivity: 'full' as const } } as unknown as typeof air
    expect(defaultPlanScenario(reference, 'base', 'pad-north', withDetour)).toEqual({
      ...scenario,
      drone_route: 'detour',
      infrastructure: { ...scenario.infrastructure, connectivity: 'full' },
    })
  })

  it('свой груз из стора → поля формы', () => {
    expect(manualToFields(manual)).toMatchObject({
      cargo_name: 'Пробы воды',
      weight_kg: '1,5',
      units: '1',
      priority: 'routine',
      ready_time: '09:00',
      deadline_time: '11:30',
      deadline_date: '2026-12-07',
    })
  })
})

// ── Опоздание и ожидание меньше минуты ──────────────────────────────────

describe('опоздание и ожидание меньше минуты', () => {
  it('признак опоздания — late_s > 0 сервера, а не округлённые минуты', () => {
    expect(latenessMark(0)).toEqual({ text: 'в срок', late: false })
    expect(latenessMark(-30)).toEqual({ text: 'в срок', late: false })
    expect(latenessMark(null)).toBeNull()
    expect(latenessMark(10)).toEqual({ text: 'опоздание меньше минуты', late: true })
    expect(latenessMark(29.9)).toEqual({ text: 'опоздание меньше минуты', late: true })
    expect(plain(latenessMark(165)!.text)).toBe('опоздание 3 мин')
  })

  it('вердикт кандидата с опозданием 10 с — «опоздание меньше минуты»', () => {
    expect(verdictInfo({ verdict: 'late', late_s: 10, reasons: [] })).toEqual({ label: 'опоздание меньше минуты', tone: 'risk', reason: null })
  })

  it('ожидание меньше минуты не превращается в «без ожидания» / «нет»', () => {
    const effect = candidateEffect({ verdict: 'on_time', pickup_at: null, wait_s: 20, cost_diff_rub: 0, occupancy_diff_s: 20 })
    expect(plain(effect!)).toBe('ожидание меньше минуты · 0 ₽ · +< 1 мин')
    expect(plain(candidateEffect({ verdict: 'on_time', pickup_at: null, wait_s: 0, cost_diff_rub: 0, occupancy_diff_s: 0 })!)).toBe('без ожидания · 0 ₽ · 0 мин')
    const rows = comparisonRows({
      empty: variant('empty', emptySummary),
      withReturn: variant('with_return', { ...withSummary, return_wait_s: 20 }),
      mode: 'drone',
      returnCargo: row102.cargo,
    })
    expect(plain(rows.find((r) => r.key === 'wait')!.withReturn!.text)).toBe('меньше минуты · 09:30–09:40')
  })

  it('погрешность разности (1e-6 с) — ноль, а не «позже»', () => {
    expect(plain(formatSignedDuration(1e-6))).toBe('0 мин')
    expect(plain(formatSignedDuration(-1e-6))).toBe('0 мин')
    expect(plain(formatSignedDuration(-300))).toBe('−5 мин')
    const c = { cost_diff_rub: 0, occupancy_diff_s: 779.9999917813975, forward_delivery_diff_s: 1e-7 }
    expect(plain(diffLine(c, row102.cargo, 'drone'))).toBe('Забрать пробы: 0 ₽ и +13 мин занятости дрона')
    expect(plain(diffLine({ ...c, forward_delivery_diff_s: 20 }, row102.cargo, 'drone'))).toBe(
      'Забрать пробы: 0 ₽ и +13 мин занятости дрона; груз туда передан позже, меньше чем на минуту',
    )
  })

  it('опоздание 15 с: строка экрана и строка диалога согласны', () => {
    const late = { ...withSummary, return_late_s: 15 }
    const rows = comparisonRows({ empty: variant('empty', emptySummary), withReturn: variant('with_return', late), mode: 'drone', returnCargo: row102.cargo })
    const ret = rows.find((r) => r.key === 'return')!.withReturn!
    expect(ret.tone).toBe('risk')
    expect(ret.note).toBe('опоздание меньше минуты')
    const preview = {
      forward: { id: 101, cargo: { name: 'Датчик давления' }, deadline_at: '2026-12-07T09:45:00+09:00' },
      return_request: { ...row102, deadline_at: '2026-12-07T10:02:45+09:00' },
      selection: { return_choice: { kind: 'request', id: 102, version: 5 } },
      variants: { empty: variant('empty', emptySummary), with_return: variant('with_return', late) },
      confirm: { allowed: true, blockers: [], lateness: [{ direction: 'return', request_id: 102, late_s: 15 }], requires_lateness_acceptance: true },
    } as unknown as PlanPreview
    expect(latenessLines(preview).map(plain)).toEqual(['Пробы нефти № 102 — опоздание меньше минуты: срок 10:02, передача 10:03'])
  })
})

// ── Отмена плана ────────────────────────────────────────────────────────

describe('отмена плана: тексты', () => {
  const forward = { id: 101 }
  it('обычный план: заявки возвращаются, заметки о своём грузе нет', () => {
    const notes = cancelNotes({ forward, return_request: { id: 102, linked_forward_request_id: null } } as never)
    expect(notes.requests).toBe('Заявки № 101 и № 102')
    expect(notes.manualId).toBeNull()
    expect(notes.manualBefore).toBeNull()
    expect(cancelNotes({ forward, return_request: null } as never).requests).toBe('Заявка № 101')
  })
  it('свой груз: заявка определяется по linked_forward_request_id плана', () => {
    const detail = { forward, return_request: { id: 107, linked_forward_request_id: 101 } } as never
    expect(manualReturnRequestId(detail)).toBe(107)
    const notes = cancelNotes(detail)
    expect(notes.requests).toBe('Заявки № 101 и № 107')
    expect(notes.manualBefore).toBe(
      'Заявка № 107 создана из своего груза: она останется в очереди и будет предложена как обратный груз при следующем планировании.',
    )
    expect(notes.manualAfter).toContain('Заявка № 107, созданная из своего груза, осталась в очереди')
    // Связь с другой прямой заявкой — не «свой груз» этого плана.
    expect(manualReturnRequestId({ forward, return_request: { id: 107, linked_forward_request_id: 99 } } as never)).toBeNull()
  })
})
