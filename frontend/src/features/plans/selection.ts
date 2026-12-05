/**
 * Выбор плана рейса (ARCHITECTURE §15.6): чистые функции без React и без расчётов.
 *
 * - `buildPlanSelection` — тело `POST /plans/preview` из среза плана в сторе и версии прямой заявки;
 * - `buildPlanConfirm` — тело `POST /plans`: тот же выбор + ключ идемпотентности, отпечаток предпросмотра
 *   и согласие на опоздание;
 * - `defaultPlanScenario` — условия по умолчанию (как `default_scenario` на сервере): дрон плана и погода
 *   из справочника, инфраструктура — из точек прямой заявки и связь — из воздушного маршрута;
 * - `syncReturnChoice` — выбранная встречная заявка после перечитывания кандидатов: версия обновляется,
 *   исчезнувшая из списка заявка снимается (выбор сбрасывается на «Порожний возврат»).
 *
 * Ключ идемпотентности живёт в сторе (`confirmKey`): один на неизменное содержимое выбора, новый — при
 * любом изменении выбора (`setPlan`). Здесь он только подставляется в тело.
 */
import type { Schema } from '@/api/client'
import type { AirRoute, Point, Reference } from '@/api/queries'
import type { RequestFieldsValues } from '@/features/requests/form'
import { buildAt, normalizeTimeInput, splitAt } from '@/features/requests/time'
import type { Mode } from '@/shared/ui'

export type PlanSelection = Schema<'PlanSelection'>
export type PlanConfirm = Schema<'PlanConfirm'>
export type PlanPreview = Schema<'PlanPreview'>
export type PlanDetail = Schema<'PlanDetail'>
export type PlanVariant = Schema<'PlanVariant'>
export type PlanVariantSummary = Schema<'PlanVariantSummary'>
export type PlanComparison = Schema<'PlanComparison'>
export type PlanLateness = Schema<'PlanLateness'>
export type ReturnCandidates = Schema<'ReturnCandidates'>
export type ReturnCandidate = Schema<'ReturnCandidate'>
export type ReturnChoice = PlanSelection['return_choice']
export type ManualReturn = Schema<'ManualReturn'>
export type ScenarioParams = Schema<'ScenarioParams'>
export type RequestRef = Schema<'RequestRef'>

export const EMPTY_CHOICE: ReturnChoice = { kind: 'empty' }

// ── Тело предпросмотра и подтверждения ──────────────────────────────────

export interface SelectionInput {
  /** Прямая заявка с версией; `null` — ещё не прочитана. */
  forward: RequestRef | null
  returnChoice: ReturnChoice
  mode: Mode
  /** ISO со смещением; `null` — часы сценария (решает сервер). */
  startAt: string | null
  /** Условия; `null` — справочник или маршрут ещё не загружены. */
  scenario: ScenarioParams | null
  /** Выбран «Свой груз…», но его поля не прошли проверку: выбора нет, предпросмотр не запрашивается. */
  manualPending?: boolean
}

/** Выбор для `POST /plans/preview`. `null` — данных не хватает, запрос не отправляется. */
export function buildPlanSelection(input: SelectionInput): PlanSelection | null {
  const { forward, returnChoice, mode, startAt, scenario, manualPending } = input
  if (!forward || !scenario || manualPending) return null
  return {
    forward: { id: forward.id, version: forward.version },
    return_choice: normalizeChoice(returnChoice),
    mode,
    start_at: startAt,
    scenario,
  }
}

/** Только поля контракта и в одном порядке: от этого зависит ключ запроса и хэш тела на сервере. */
function normalizeChoice(choice: ReturnChoice): ReturnChoice {
  switch (choice.kind) {
    case 'request':
      return { kind: 'request', id: choice.id, version: choice.version }
    case 'manual':
      return { kind: 'manual', request: choice.request }
    default:
      return { kind: 'empty' }
  }
}

export interface ConfirmExtras {
  fingerprint: string
  idempotencyKey: string
  acceptLateness: boolean
}

/** Тело `POST /plans`: выбор, по которому получен показанный предпросмотр, и его отпечаток. */
export function buildPlanConfirm(selection: PlanSelection, extras: ConfirmExtras): PlanConfirm {
  return {
    ...selection,
    accept_lateness: extras.acceptLateness,
    idempotency_key: extras.idempotencyKey,
    fingerprint: extras.fingerprint,
  }
}

/** Ключ содержимого выбора (запросы TanStack Query, сравнение). */
export function selectionKey(selection: PlanSelection | null): string {
  return selection ? JSON.stringify(selection) : ''
}

// ── Условия по умолчанию ────────────────────────────────────────────────

/**
 * Условия плана по умолчанию — те же правила, что у сервера (`plans.default_scenario`, §5.5):
 * дрон `defaults.plan_drone_id`, погода — пресет `defaults.weather_preset`, площадки и зарядка — из точек,
 * маршрут дрона — в обход зон без связи, если обход построен, связь — `default_connectivity` выбранного маршрута.
 * Нет нужных данных — `null`.
 */
export function defaultPlanScenario(
  reference: Pick<Reference, 'defaults' | 'weather_presets' | 'points'>,
  originId: string,
  destinationId: string,
  air: Pick<AirRoute, 'origin_id' | 'destination_id' | 'default_connectivity' | 'detour'> | null,
): ScenarioParams | null {
  const origin: Point | undefined = reference.points.find((p) => p.id === originId)
  const destination: Point | undefined = reference.points.find((p) => p.id === destinationId)
  if (!origin || !destination || !air || air.origin_id !== originId || air.destination_id !== destinationId) return null
  const preset =
    reference.weather_presets.find((p) => p.id === reference.defaults.weather_preset) ?? reference.weather_presets[0]
  if (!preset) return null
  return {
    drone_id: reference.defaults.plan_drone_id,
    weather: { ...preset.weather, preset: preset.id },
    infrastructure: {
      pad_origin: origin.pad,
      pad_destination: destination.pad,
      charging_base: origin.charging,
      charging_site: destination.charging,
      connectivity: (air.detour ?? air).default_connectivity,
    },
    vehicle_overrides: { drone: null, car: null, helicopter: null },
    // Прямой маршрут пересекает зону без связи — по умолчанию обход (если он построен).
    drone_route: air.detour ? 'detour' : 'direct',
  }
}

// ── Радиогруппа «Обратный груз» ─────────────────────────────────────────

export type ReturnRadioValue = 'empty' | 'manual' | `request:${number}`

/** Значение радиогруппы: открыт «Свой груз…» — `manual`, даже если его поля ещё не заполнены. */
export function radioValueOf(choice: ReturnChoice, manualOpen: boolean): ReturnRadioValue {
  if (manualOpen || choice.kind === 'manual') return 'manual'
  if (choice.kind === 'request') return `request:${choice.id}`
  return 'empty'
}

/** `request:102` → 102; иначе `null`. */
export function requestIdOfRadio(value: string): number | null {
  const m = /^request:(\d+)$/.exec(value)
  return m ? Number(m[1]) : null
}

/** Встречная заявка выбрана в радиогруппе → выбор с её текущей версией. */
export function choiceForCandidate(candidate: Pick<ReturnCandidate, 'request'>): ReturnChoice {
  return { kind: 'request', id: candidate.request.id, version: candidate.request.version }
}

/** Встречную заявку можно выбрать: недоступный вариант виден, но не выбирается (DESIGN §3.7). */
export function isSelectable(candidate: Pick<ReturnCandidate, 'verdict'>): boolean {
  return candidate.verdict !== 'restricted'
}

export interface SyncResult {
  choice: ReturnChoice
  /** Выбранной заявки больше нет среди кандидатов: выбор сброшен на «Порожний возврат». */
  droppedId: number | null
}

/**
 * Выбор после свежего списка кандидатов: у выбранной заявки — актуальная версия (её изменили — выбор
 * сохраняется, если заявка всё ещё встречная и открыта); пропала из списка — «Порожний возврат».
 * Ничего не изменилось — возвращается тот же объект `choice`.
 */
export function syncReturnChoice(choice: ReturnChoice, items: readonly Pick<ReturnCandidate, 'request'>[]): SyncResult {
  if (choice.kind !== 'request') return { choice, droppedId: null }
  const found = items.find((c) => c.request.id === choice.id)
  if (!found) return { choice: EMPTY_CHOICE, droppedId: choice.id }
  if (found.request.version === choice.version) return { choice, droppedId: null }
  return { choice: { kind: 'request', id: choice.id, version: found.request.version }, droppedId: null }
}

// ── Свой груз ───────────────────────────────────────────────────────────

/** Число в поле ввода: запятая — десятичный разделитель. */
function numberText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value).replace('.', ',') : ''
}

/** Сохранённый в сторе свой груз → поля формы (после перезагрузки страницы). */
export function manualToFields(m: ManualReturn): RequestFieldsValues {
  const ready = splitAt(m.ready_at)
  const deadline = splitAt(m.deadline_at)
  return {
    recipient_unit: m.recipient_unit ?? '',
    cargo_name: m.cargo.name,
    cargo_kind: m.cargo.kind,
    units: numberText(m.cargo.units),
    weight_kg: numberText(m.cargo.weight_kg),
    divisible: m.cargo.divisible,
    priority: m.priority,
    reason: m.reason ?? '',
    causes_downtime: m.causes_downtime,
    rate: numberText(m.downtime_rate_rub_per_min),
    ready_time: ready?.time ?? '',
    ready_date: ready?.date ?? '',
    deadline_time: deadline?.time ?? '',
    deadline_date: deadline?.date ?? '',
  }
}

// ── Старт ───────────────────────────────────────────────────────────────

export type StartInput = { ok: true; startAt: string | null } | { ok: false; message: string }

export const START_TIME_ERROR = 'Укажите время в формате ЧЧ:ММ'

/**
 * Время старта ЧЧ:ММ в дату часов сценария → `startAt` для стора. Совпадает с часами — `null`
 * (старт по часам сценария решает сервер); неверный ввод — ошибка поля.
 */
export function startAtFromInput(raw: string, clockAt: string | null | undefined, offsetMin: number): StartInput {
  const clock = splitAt(clockAt)
  const time = normalizeTimeInput(raw)
  if (!time || !clock) return { ok: false, message: START_TIME_ERROR }
  if (time === clock.time) return { ok: true, startAt: null }
  const at = buildAt(clock.date, time, offsetMin)
  return at ? { ok: true, startAt: at } : { ok: false, message: START_TIME_ERROR }
}
