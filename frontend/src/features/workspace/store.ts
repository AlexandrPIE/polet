/**
 * Стор рабочего пространства (ARCHITECTURE §13.1). Два среза:
 *
 * Срез расчёта — свободный расчёт на вкладке «Расчёт»:
 *  - `draft` — черновик (`OrderDraft` контракта; валидные значения формы синхронизируются сюда),
 *    `setDraft(patch)` — слияние по верхнему уровню: `setDraft({ forward: {...} })` заменяет груз целиком;
 *  - `selectedMode` / `setSelectedMode(mode)` — выбранная карточка транспорта (маршрут на карте);
 *  - `orderId` — открытый сохранённый расчёт; `loadOrder(detail)` — загрузить его в черновик;
 *  - `resetToDemo()` — новый расчёт со значениями по умолчанию из справочника (`defaults`);
 *  - `dirty` — есть несохранённые изменения; `markSaved(orderId?, version?)` — после сохранения;
 *  - `orderVersion` — `updated_at` сохранённого расчёта, на котором основан черновик: расчёт изменён на сервере
 *    (например, правкой базового сценария на экране сравнения), если версия с сервера отличается;
 *  - `fillDraft(patch)` — дополнить черновик значениями справочника (погода, инфраструктура точек…)
 *    без признака несохранённых изменений; `detachOrder()` — продолжить как новый расчёт.
 *
 * Смена пункта отправления или назначения через `setDraft` сбрасывает `infrastructure` в `null`
 * (ARCHITECTURE §5.4): форма расчёта заполняет её заново значениями справочника для новых точек.
 * Выбор маршрута дрона (`drone_route`: напрямую · в обход зон без связи) при этом сбрасывается в `null` (напрямую).
 *
 * Срез плана — план рейса по заявке (`/requests/:id/plan`, §15.6):
 *  - `forwardRequestId`, `returnChoice` (порожний · заявка · ручной), `planScenario` (условия расчёта плана),
 *    `startAt`, `planMode` (транспорт плана); `setPlan(patch)`, `resetPlan(forwardRequestId?)`;
 *  - `confirmKey` — ключ подтверждения (идемпотентность `POST /plans`): создаётся один раз на содержимое
 *    выбора и переиспользуется при повторе запроса; меняется только при изменении выбора.
 *
 * Пункты А и Б на карте — производные (`selectEndpoints` в features/map/scene.ts): в свободном расчёте —
 * из черновика, в очереди и плане — из заявки.
 *
 * Состояние переживает перезагрузку страницы (sessionStorage): адрес `/calc` после перезагрузки
 * показывает тот же черновик, кроме пунктов А и Б — новый расчёт после перезагрузки начинается с пунктов
 * по умолчанию из справочника (База → «Северная»). Сохранённый расчёт при открытии `/orders/:id` перечитывается с сервера.
 */
import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import type { Schema } from '@/api/client'
import type { Mode } from '@/shared/ui'

export type OrderDraft = Schema<'OrderDraft'>
export type OrderDetail = Schema<'OrderDetail'>
export type Defaults = Schema<'Defaults'>
export type ScenarioParams = Schema<'ScenarioParams'>
export type ReturnChoice = Schema<'PlanSelection'>['return_choice']

export interface CalcSlice {
  draft: OrderDraft
  selectedMode: Mode
  orderId: string | null
  dirty: boolean
  /** `updated_at` сохранённого расчёта, с которого взят черновик; `null` — новый расчёт. */
  orderVersion: string | null
  /** Значения по умолчанию из `GET /reference` (кладёт оболочка при загрузке справочников). */
  defaults: Defaults | null
  setDraft: (patch: Partial<OrderDraft>) => void
  setSelectedMode: (mode: Mode) => void
  loadOrder: (detail: OrderDetail) => void
  resetToDemo: () => void
  markSaved: (orderId?: string, version?: string) => void
  /** Дополнить черновик (значения справочника): изменений не ставит, заданное пользователем не трогает — решает вызывающий. */
  fillDraft: (patch: Partial<OrderDraft>) => void
  /** Открытый сохранённый расчёт становится новым: `orderId = null`, есть несохранённые изменения. */
  detachOrder: () => void
  /** Справочники загружены: пустые поля черновика заполняются значениями по умолчанию. Изменений не ставит. */
  applyDefaults: (defaults: Defaults) => void
}

export interface PlanFields {
  forwardRequestId: number | null
  returnChoice: ReturnChoice
  planScenario: ScenarioParams | null
  /** ISO со смещением +09:00; `null` — часы сценария (решает сервер). */
  startAt: string | null
  planMode: Mode
}

export interface PlanSlice extends PlanFields {
  confirmKey: string
  setPlan: (patch: Partial<PlanFields>) => void
  resetPlan: (forwardRequestId?: number | null) => void
}

export type WorkspaceState = CalcSlice & PlanSlice

// ── Значения по умолчанию ────────────────────────────────────────────────

export const EMPTY_RETURN: ReturnChoice = { kind: 'empty' }

/** Черновик нового расчёта из значений по умолчанию справочника. Груз и погоду заполняет форма (T2A). */
export function demoDraft(defaults: Defaults | null): OrderDraft {
  if (!defaults) return {}
  return {
    origin_id: defaults.origin_id,
    destination_id: defaults.destination_id,
    drone_id: defaults.drone_id,
    deadline_h: defaults.deadline_h,
    downtime_applies: true,
    downtime_rate_rub_per_min: defaults.downtime_rate_rub_per_min,
  }
}

function initialPlan(forwardRequestId: number | null = null): PlanFields {
  return { forwardRequestId, returnChoice: EMPTY_RETURN, planScenario: null, startAt: null, planMode: 'drone' }
}

export function newConfirmKey(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

const PLAN_KEYS: (keyof PlanFields)[] = ['forwardRequestId', 'returnChoice', 'planScenario', 'startAt', 'planMode']

// ── Хранилище: sessionStorage в браузере, память — в тестах ─────────────

function memoryStorage(): StateStorage {
  const m = new Map<string, string>()
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  }
}

const storage = createJSONStorage(() =>
  typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : memoryStorage(),
)

// ── Стор ─────────────────────────────────────────────────────────────────

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      // срез расчёта
      draft: {},
      selectedMode: 'drone',
      orderId: null,
      dirty: false,
      orderVersion: null,
      defaults: null,

      setDraft: (patch) => {
        const prev = get().draft
        const changed = (Object.keys(patch) as (keyof OrderDraft)[]).some((k) => !same(prev[k], patch[k]))
        if (!changed) return
        const next: OrderDraft = { ...prev, ...patch }
        // §5.4: при смене пункта инфраструктура сбрасывается к значениям справочника для новых точек.
        const pointsChanged =
          ('origin_id' in patch && !same(prev.origin_id, patch.origin_id)) ||
          ('destination_id' in patch && !same(prev.destination_id, patch.destination_id))
        if (pointsChanged && !('infrastructure' in patch)) next.infrastructure = null
        // Обход зон без связи строится для пары точек: у новой пары маршрут дрона снова прямой, пока логист не выберет.
        if (pointsChanged && !('drone_route' in patch)) next.drone_route = null
        set({ draft: next, dirty: true })
      },
      fillDraft: (patch) => {
        const prev = get().draft
        const changed = (Object.keys(patch) as (keyof OrderDraft)[]).some((k) => !same(prev[k], patch[k]))
        if (changed) set({ draft: { ...prev, ...patch } })
      },
      detachOrder: () => {
        if (get().orderId !== null) set({ orderId: null, orderVersion: null, dirty: true })
      },
      setSelectedMode: (mode) => {
        if (get().selectedMode !== mode) set({ selectedMode: mode })
      },
      loadOrder: (detail) => {
        const base = detail.scenarios.find((s) => s.kind === 'base') ?? detail.scenarios[0]
        set({ draft: { ...(base?.inputs ?? {}) }, orderId: detail.id, orderVersion: detail.updated_at, dirty: false })
      },
      resetToDemo: () => set({ draft: demoDraft(get().defaults), orderId: null, orderVersion: null, dirty: false }),
      markSaved: (orderId, version) =>
        set({ dirty: false, ...(orderId !== undefined ? { orderId } : {}), ...(version !== undefined ? { orderVersion: version } : {}) }),
      applyDefaults: (defaults) => {
        const s = get()
        const demo = demoDraft(defaults)
        const filled: OrderDraft = { ...s.draft }
        let changed = false
        for (const [k, v] of Object.entries(demo) as [keyof OrderDraft, OrderDraft[keyof OrderDraft]][]) {
          if (filled[k] === undefined || filled[k] === null) {
            ;(filled as Record<string, unknown>)[k] = v
            changed = true
          }
        }
        set({ defaults, ...(changed ? { draft: filled } : {}) })
      },

      // срез плана
      ...initialPlan(),
      confirmKey: newConfirmKey(),
      setPlan: (patch) => {
        const s = get()
        const next: PlanFields = { ...pickPlan(s), ...patch }
        if (PLAN_KEYS.every((k) => same(s[k], next[k]))) return
        set({ ...next, confirmKey: newConfirmKey() })
      },
      resetPlan: (forwardRequestId = null) => set({ ...initialPlan(forwardRequestId), confirmKey: newConfirmKey() }),
    }),
    {
      name: 'polet.workspace',
      // v4: ставка простоя по умолчанию сменилась (180 ₽/мин) — у нового расчёта прежняя подставленная ставка сбрасывается.
      version: 4,
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Partial<WorkspaceState>
        if (version < 4 && p.draft && (p.orderId ?? null) === null) {
          const { downtime_rate_rub_per_min: _rate, ...draft } = p.draft
          return { ...p, draft }
        }
        return p
      },
      storage,
      // Новый расчёт не запоминает пункты и ставку простоя по умолчанию: после перезагрузки их подставит
      // свежий справочник (applyDefaults). Ставку, которую ввёл пользователь, черновик хранит.
      // При чтении пункты убираются тоже — на случай состояния, записанного до этого правила.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<WorkspaceState>
        const draft = p.draft && (p.orderId ?? null) === null ? withoutEndpoints(p.draft) : p.draft
        return { ...current, ...p, ...(draft ? { draft } : {}) }
      },
      partialize: (s) => ({
        draft: s.orderId === null ? withoutDefaultRate(withoutEndpoints(s.draft), s.defaults) : s.draft,
        selectedMode: s.selectedMode,
        orderId: s.orderId,
        dirty: s.dirty,
        orderVersion: s.orderVersion,
        forwardRequestId: s.forwardRequestId,
        returnChoice: s.returnChoice,
        planScenario: s.planScenario,
        startAt: s.startAt,
        planMode: s.planMode,
        confirmKey: s.confirmKey,
      }),
    },
  ),
)

/** Черновик без пунктов А и Б и того, что от них зависит (условия площадок, ветка маршрута дрона). */
function withoutEndpoints(draft: OrderDraft): OrderDraft {
  const { origin_id: _o, destination_id: _d, infrastructure: _i, drone_route: _r, ...rest } = draft
  return rest
}

/** Ставка простоя, совпадающая со ставкой справочника, не сохраняется: после перезагрузки её подставит справочник. */
function withoutDefaultRate(draft: OrderDraft, defaults: Defaults | null): OrderDraft {
  if (!defaults || draft.downtime_rate_rub_per_min !== defaults.downtime_rate_rub_per_min) return draft
  const { downtime_rate_rub_per_min: _rate, ...rest } = draft
  return rest
}

function pickPlan(s: PlanFields): PlanFields {
  return {
    forwardRequestId: s.forwardRequestId,
    returnChoice: s.returnChoice,
    planScenario: s.planScenario,
    startAt: s.startAt,
    planMode: s.planMode,
  }
}

/** Короткие действия вне React. */
export const workspaceActions = {
  setDraft: (patch: Partial<OrderDraft>) => useWorkspace.getState().setDraft(patch),
  fillDraft: (patch: Partial<OrderDraft>) => useWorkspace.getState().fillDraft(patch),
  setSelectedMode: (mode: Mode) => useWorkspace.getState().setSelectedMode(mode),
  setPlan: (patch: Partial<PlanFields>) => useWorkspace.getState().setPlan(patch),
  applyDefaults: (defaults: Defaults) => useWorkspace.getState().applyDefaults(defaults),
}
