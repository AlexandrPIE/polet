/**
 * Тексты экрана плана рейса (DESIGN §3.7, §3.8): вердикты кандидатов, строки сравнения вариантов,
 * строка разницы, перечень опозданий. Только сборка строк из ответа API и форматтеров
 * `shared/lib/format.ts` — frontend ничего не вычитает и не складывает: разница и опоздания приходят
 * с сервера (`comparison`, `confirm.lateness`, `*_late_s`).
 */
import type { RequestRow } from '@/api/queries'
import { durationWords, hasWait, isLate, isNonZeroDiff, latenessText } from '@/features/results/labels'
import { formatPlaces } from '@/features/requests/display'
import { formatAt, formatDuration, formatMass, formatRub, isPresent, NO_DATA } from '@/shared/lib/format'
import type { Mode } from '@/shared/ui'
import type {
  ManualReturn,
  PlanComparison,
  PlanDetail,
  PlanPreview,
  PlanVariant,
  PlanVariantSummary,
  ReturnCandidate,
} from './selection'

type Cargo = RequestRow['cargo']
type CargoLike = { cargo: Cargo }

// ── Общие ───────────────────────────────────────────────────────────────

/**
 * Разность со знаком: «+13 мин», «−5 мин», «+< 1 мин», «0 мин»; `null` — «Нет данных».
 * Разность в пределах допуска сервера (1 мс; приходит неокруглённой) — ноль.
 */
export function formatSignedDuration(seconds: number | null | undefined): string {
  if (!isPresent(seconds)) return NO_DATA
  if (!isNonZeroDiff(seconds)) return formatDuration(0)
  return `${seconds > 0 ? '+' : '\u2212'}${formatDuration(Math.abs(seconds))}`
}

/**
 * Опоздание: «в срок», «опоздание 3 мин», «опоздание меньше минуты». Признак — `late_s > 0` сервера:
 * по нему же сервер собирает `confirm.lateness`, поэтому строка и диалог согласия не расходятся.
 */
export function latenessMark(lateS: number | null | undefined): { text: string; late: boolean } | null {
  if (!isPresent(lateS)) return null
  if (!isLate(lateS)) return { text: 'в срок', late: false }
  return { text: latenessText(lateS), late: true }
}

const MODE_GENITIVE: Record<Mode, string> = { drone: 'дрона', car: 'автомобиля', helicopter: 'вертолёта' }
const MODE_NOMINATIVE: Record<Mode, string> = { drone: 'Дрон', car: 'Автомобиль', helicopter: 'Вертолёт' }

const isSample = (cargo: Cargo | null | undefined) => cargo?.kind === 'sample'

/** «Датчик давления · 4 кг». */
export function cargoShort(c: CargoLike): string {
  return `${c.cargo.name} · ${formatMass(c.cargo.weight_kg)}`
}

// ── Кандидаты ───────────────────────────────────────────────────────────

export type VerdictTone = 'ok' | 'risk' | 'fail'

export interface VerdictInfo {
  /** «в срок», «опоздание 3 мин», «недоступен». */
  label: string
  tone: VerdictTone
  /** Причина словами (у недоступного — конкретная: «Неделимое место весит 8 кг при пределе 5 кг»). */
  reason: string | null
}

/** Вердикт встречной заявки для выбранного транспорта (§15.5). */
export function verdictInfo(c: Pick<ReturnCandidate, 'verdict' | 'late_s' | 'reasons'>): VerdictInfo {
  if (c.verdict === 'restricted') {
    const reason = c.reasons.find((r) => r.severity === 'fail' || r.severity === 'insufficient') ?? c.reasons[0]
    return { label: 'недоступен', tone: 'fail', reason: reason?.message ?? 'Транспорт не проходит проверку модели' }
  }
  if (c.verdict === 'late') {
    const mark = latenessMark(c.late_s)
    if (mark?.late) return { label: mark.text, tone: 'risk', reason: null }
    // Обратный груз в срок, но ожидание сдвигает передачу прямого груза.
    const reason = c.reasons.find((r) => r.code === 'deadline_missed')?.message ?? 'Ожидание обратного груза задерживает прямой груз'
    return { label: 'опоздание прямого груза', tone: 'risk', reason }
  }
  return { label: 'в срок', tone: 'ok', reason: null }
}

/** «№ 102 · Пробы нефти · 2 кг». */
export function candidateTitle(c: Pick<ReturnCandidate, 'request'>): string {
  return `№ ${c.request.id} · ${cargoShort(c.request)}`
}

/** «готовы в 09:40 · для: Лаборатория». */
export function candidateMeta(c: Pick<ReturnCandidate, 'request'>): string {
  const r = c.request
  const word = isSample(r.cargo) || r.cargo.units > 1 ? 'готовы' : 'готов'
  const parts = [`${word} в ${formatAt(r.ready_at)}`, `до ${formatAt(r.deadline_at)}`]
  if (r.cargo.units > 1) parts.unshift(formatPlaces(r.cargo.units))
  if (r.recipient_unit?.trim()) parts.push(`для: ${r.recipient_unit.trim()}`)
  return parts.join(' · ')
}

/**
 * Цена решения у выполнимого кандидата: «погрузка 09:40 · ожидание 10 мин · +1 300 ₽ · +13 мин».
 * У недоступного — `null`.
 */
export function candidateEffect(
  c: Pick<ReturnCandidate, 'verdict' | 'pickup_at' | 'wait_s' | 'cost_diff_rub' | 'occupancy_diff_s'>,
): string | null {
  if (c.verdict === 'restricted') return null
  const wait = hasWait(c.wait_s) ? `ожидание ${durationWords(c.wait_s)}` : 'без ожидания'
  const parts = [wait, formatRub(c.cost_diff_rub, { signed: true }), formatSignedDuration(c.occupancy_diff_s)]
  if (c.pickup_at) parts.unshift(`погрузка ${formatAt(c.pickup_at)}`)
  return parts.join(' · ')
}

/** Кандидатов нет: «Встречных заявок с площадки „Северная“ на базу нет». */
export function noCandidatesText(siteName: string): string {
  return `Встречных заявок с площадки «${siteName}» на базу нет`
}

// ── Состав плана ────────────────────────────────────────────────────────

/** Груз обратно для строк и подписей: заявка, свой груз или ничего. */
export type ReturnCargoRef =
  | { kind: 'empty' }
  | { kind: 'request'; id: number; cargo: Cargo }
  | { kind: 'manual'; cargo: Cargo }

export function returnCargoOf(
  preview: Pick<PlanPreview, 'return_request' | 'selection'> | null,
  fallback?: { request?: CargoLike & { id: number }; manual?: ManualReturn } | null,
): ReturnCargoRef {
  if (preview?.return_request) return { kind: 'request', id: preview.return_request.id, cargo: preview.return_request.cargo }
  if (preview && preview.selection.return_choice.kind === 'manual') return { kind: 'manual', cargo: preview.selection.return_choice.request.cargo }
  if (fallback?.request) return { kind: 'request', id: fallback.request.id, cargo: fallback.request.cargo }
  if (fallback?.manual) return { kind: 'manual', cargo: fallback.manual.cargo }
  return { kind: 'empty' }
}

/** «Туда · Датчик давления · 4 кг · № 101». */
export function forwardLine(r: CargoLike & { id: number }): string {
  return `Туда · ${cargoShort(r)} · № ${r.id}`
}

/** «Обратно · Пробы нефти · 2 кг · № 102» / «Обратно · Пробы · 1 кг · свой груз» / «Обратно · порожний». */
export function returnLine(ref: ReturnCargoRef): string {
  if (ref.kind === 'empty') return 'Обратно · порожний'
  if (ref.kind === 'manual') return `Обратно · ${cargoShort(ref)} · свой груз`
  return `Обратно · ${cargoShort(ref)} · № ${ref.id}`
}

/** Заголовок столбца варианта: «Порожний», «С № 102», «Со своим грузом». */
export function variantTitle(kind: PlanVariant['kind'], ref: ReturnCargoRef): string {
  if (kind === 'empty') return 'Порожний'
  if (ref.kind === 'request') return `С № ${ref.id}`
  return 'Со своим грузом'
}

// ── Сравнение вариантов ─────────────────────────────────────────────────

export interface Cell {
  text: string
  /** Моноширинным (времена). */
  mono?: boolean
  tone?: 'risk' | 'muted'
  /** Дополнение второй строкой: «опоздание 3 мин». */
  note?: string
}

export interface ComparisonRow {
  key: string
  label: string
  empty: Cell
  withReturn: Cell | null
}

const at = (value: string | null | undefined): Cell => {
  const text = formatAt(value)
  return text === NO_DATA ? { text, tone: 'muted' } : { text, mono: true }
}

const money = (value: number | null | undefined): Cell => {
  const text = formatRub(value)
  return text === NO_DATA ? { text, tone: 'muted' } : { text }
}

function withLate(cell: Cell, lateS: number | null | undefined): Cell {
  const mark = latenessMark(lateS)
  return mark?.late ? { ...cell, tone: 'risk', note: mark.text } : cell
}

function waitCell(s: PlanVariantSummary): Cell {
  if (!hasWait(s.return_wait_s)) return { text: 'нет' }
  const range = s.return_wait_from_at && s.return_wait_to_at ? ` · ${formatAt(s.return_wait_from_at)}–${formatAt(s.return_wait_to_at)}` : ''
  return { text: `${durationWords(s.return_wait_s)}${range}`, mono: Boolean(range) }
}

function downtimeCell(s: PlanVariantSummary): Cell {
  if (!s.downtime.applies) return { text: 'простоя нет', tone: 'muted' }
  return money(s.downtime.loss_rub)
}

/**
 * Ячейка варианта без сводки (транспорт не проходит проверку или данных недостаточно): в первой строке —
 * статус словом, в остальных — «Нет данных».
 */
function unavailableCell(variant: PlanVariant, mode: Mode, first: boolean): Cell {
  if (!first) return { text: NO_DATA, tone: 'muted' }
  const status = variant.result.vehicles[mode].status
  return { text: status === 'insufficient_data' ? 'Недостаточно данных' : 'Не проходит проверку модели', tone: 'risk' }
}

export interface ComparisonInput {
  empty: PlanVariant
  withReturn: PlanVariant | null
  mode: Mode
  returnCargo: Cargo | null
}

/**
 * Строки таблицы сравнения: значения — из сводок вариантов (`PlanVariantSummary`), только форматирование.
 * У порожнего варианта передача обратного груза — «Пробы остаются на площадке».
 */
export function comparisonRows({ empty, withReturn, mode, returnCargo }: ComparisonInput): ComparisonRow[] {
  const sample = isSample(returnCargo)
  const rows: { key: string; label: string; cell: (s: PlanVariantSummary, kind: PlanVariant['kind']) => Cell }[] = [
    { key: 'cycles', label: 'Циклов', cell: (s) => ({ text: String(s.cycles_count) }) },
    { key: 'forward', label: 'Груз туда передан', cell: (s) => withLate(at(s.forward_delivered_at), s.forward_late_s) },
    { key: 'wait', label: sample ? 'Ожидание проб' : 'Ожидание груза', cell: (s, kind) => (kind === 'empty' ? { text: 'нет' } : waitCell(s)) },
    { key: 'departure', label: 'Отправление с площадки', cell: (s) => at(s.site_departure_at) },
    {
      key: 'return',
      label: sample ? 'Пробы переданы' : 'Груз обратно передан',
      cell: (s, kind) =>
        kind === 'empty' || !s.return_delivered_at
          ? { text: sample ? 'Пробы остаются на площадке' : 'Груз остаётся на площадке', tone: 'muted' }
          : withLate(at(s.return_delivered_at), s.return_late_s),
    },
    { key: 'free', label: `${MODE_NOMINATIVE[mode]} свободен`, cell: (s) => at(s.vehicle_free_at) },
    { key: 'cost', label: 'Перевозка', cell: (s) => money(s.cost_total_rub) },
    { key: 'downtime', label: 'Потери от простоя', cell: downtimeCell },
    { key: 'total', label: 'Итого с простоем', cell: (s) => money(s.total_with_downtime_rub) },
  ]
  const cellOf = (variant: PlanVariant, row: (typeof rows)[number], first: boolean): Cell =>
    variant.summary ? row.cell(variant.summary, variant.kind) : unavailableCell(variant, mode, first)
  return rows.map((row, i) => ({
    key: row.key,
    label: row.label,
    empty: cellOf(empty, row, i === 0),
    withReturn: withReturn ? cellOf(withReturn, row, i === 0) : null,
  }))
}

/**
 * Строка-вывод под таблицей: «Забрать пробы: +1 300 ₽ и +13 мин занятости дрона».
 * Разница — из `comparison` сервера; неизвестная — «Нет данных».
 */
export function diffLine(comparison: PlanComparison | null, returnCargo: Cargo | null, mode: Mode): string {
  const what = isSample(returnCargo) ? 'Забрать пробы' : 'Забрать обратный груз'
  if (!comparison) return `${what}: ${NO_DATA}`
  const cost = formatRub(comparison.cost_diff_rub, { signed: true })
  const time = formatSignedDuration(comparison.occupancy_diff_s)
  let line = `${what}: ${cost} и ${time} занятости ${MODE_GENITIVE[mode]}`
  const fwd = comparison.forward_delivery_diff_s
  if (isNonZeroDiff(fwd) && fwd > 0) {
    line += Math.round(fwd / 60) === 0 ? '; груз туда передан позже, меньше чем на минуту' : `; груз туда передан позже на ${formatDuration(fwd)}`
  }
  return line
}

// ── Опоздания ───────────────────────────────────────────────────────────

/**
 * Перечень опозданий для диалога согласия: «Пробы № 102 опоздают на 3 мин: срок 10:00, передача 10:03».
 * Срок — из заявки (или своего груза), передача — из сводки выбранного варианта, величина — `late_s` сервера.
 */
export function latenessLines(preview: Pick<PlanPreview, 'confirm' | 'forward' | 'return_request' | 'selection' | 'variants'>): string[] {
  const chosen = preview.variants.with_return ?? preview.variants.empty
  const summary = chosen.summary
  return preview.confirm.lateness.map((l) => {
    if (l.direction === 'forward') {
      const name = preview.forward.cargo.name
      return `${name} № ${preview.forward.id} — ${latenessText(l.late_s)}: срок ${formatAt(preview.forward.deadline_at)}, передача ${formatAt(summary?.forward_delivered_at)}`
    }
    const manual = preview.selection.return_choice.kind === 'manual' ? preview.selection.return_choice.request : null
    const cargo = preview.return_request?.cargo ?? manual?.cargo ?? null
    const deadline = preview.return_request?.deadline_at ?? manual?.deadline_at ?? null
    const who = l.request_id !== null ? `№ ${l.request_id}` : 'свой груз'
    const name = cargo ? cargo.name : 'Обратный груз'
    return `${name} ${who} — ${latenessText(l.late_s)}: срок ${formatAt(deadline)}, передача ${formatAt(summary?.return_delivered_at)}`
  })
}

// ── Отмена плана ────────────────────────────────────────────────────────

/** «Заявки № 101 и № 102» / «Заявка № 101». */
export function requestNumbers(ids: readonly number[]): string {
  if (ids.length === 1) return `Заявка № ${ids[0]}`
  return `Заявки ${ids.map((id) => `№ ${id}`).join(' и ')}`
}

/**
 * Обратная заявка, созданная при подтверждении из «Свой груз…»: у неё `linked_forward_request_id` —
 * прямая заявка этого плана. Только по данным плана из API; иначе `null`.
 */
export function manualReturnRequestId(detail: Pick<PlanDetail, 'forward' | 'return_request'>): number | null {
  const r = detail.return_request
  return r && r.linked_forward_request_id !== null && r.linked_forward_request_id === detail.forward.id ? r.id : null
}

export interface CancelNotes {
  /** «Заявки № 101 и № 102» — все заявки плана: при отмене они возвращаются в очередь открытыми. */
  requests: string
  /** Номер заявки, созданной из своего груза; `null` — такой заявки нет. */
  manualId: number | null
  /** Для подтверждения отмены: заявка из своего груза останется в очереди. */
  manualBefore: string | null
  /** После отмены: заявка из своего груза осталась в очереди. */
  manualAfter: string | null
}

/** Тексты подтверждения отмены и уведомления после неё (§15.6: отмена возвращает в очередь все заявки плана). */
export function cancelNotes(detail: Pick<PlanDetail, 'forward' | 'return_request'>): CancelNotes {
  const ids = [detail.forward.id, detail.return_request?.id].filter((x): x is number => typeof x === 'number')
  const manualId = manualReturnRequestId(detail)
  const tail = 'будет предложена как обратный груз при следующем планировании.'
  return {
    requests: requestNumbers(ids),
    manualId,
    manualBefore: manualId === null ? null : `Заявка № ${manualId} создана из своего груза: она останется в очереди и ${tail}`,
    manualAfter: manualId === null ? null : `Заявка № ${manualId}, созданная из своего груза, осталась в очереди и ${tail}`,
  }
}

// ── Кнопка «Подтвердить план» ───────────────────────────────────────────

export interface ConfirmGateInput {
  /** Выбор собран (прямая заявка прочитана, условия есть, свой груз заполнен). */
  hasSelection: boolean
  manualPending: boolean
  /** Ждём свежий предпросмотр (задержка 300 мс или запрос в пути). */
  waiting: boolean
  /** Предпросмотр не выполнен (ошибка). */
  failed: boolean
  preview: Pick<PlanPreview, 'confirm'> | null
}

export interface ConfirmGate {
  enabled: boolean
  /** Причина под кнопкой — текстом, не только подсказкой (DESIGN §3.7, §7). */
  reason: string | null
  /** Подтверждение пойдёт через диалог согласия на опоздание. */
  needsLatenessAcceptance: boolean
}

/** Состояние «Подтвердить план»: нет расчёта, заблокировано с причиной, нужно согласие на опоздание. */
export function confirmGate(i: ConfirmGateInput): ConfirmGate {
  const closed = (reason: string): ConfirmGate => ({ enabled: false, reason, needsLatenessAcceptance: false })
  if (i.manualPending) return closed('Заполните поля своего груза — без них расчёта нет')
  if (!i.hasSelection) return closed('Загружаем заявку и условия…')
  if (i.waiting) return closed('Идёт расчёт…')
  if (i.failed) return closed('Расчёт не выполнен — подтверждать нечего')
  if (!i.preview) return closed('Идёт расчёт…')
  const c = i.preview.confirm
  if (!c.allowed) {
    const reasons = c.blockers.map((b) => b.message)
    return closed(reasons.length ? reasons.join(' ') : 'Транспорт не проходит проверку модели')
  }
  return {
    enabled: true,
    reason: c.requires_lateness_acceptance ? 'По расчёту есть опоздание — подтверждение потребует согласия' : null,
    needsLatenessAcceptance: c.requires_lateness_acceptance,
  }
}
