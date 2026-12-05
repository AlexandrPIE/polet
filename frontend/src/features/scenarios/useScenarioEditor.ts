/**
 * Редактор одного столбца сравнения (DESIGN §3.3).
 *
 * Правка поля → отложенное (~400 мс) сохранение `PUT /orders/{id}/scenarios/{sid}` → пересчёт на сервере.
 * - Запросы одного столбца идут строго по очереди: новая правка во время сохранения отправится сразу после него,
 *   с последними входами. Так ответы не обгоняют друг друга.
 * - Пока ждём или сохраняем — `busy`: итоги столбца приглушены.
 * - Поле с ошибкой разбора (не число, пустое обязательное) не отправляется; 422 сервера раскладывается по полям.
 * - Ушли со страницы до истечения задержки — сохранение отправляется сразу.
 * - Сменился сценарий (создан осторожный, открыт другой расчёт) — отложенная правка прежнего сценария
 *   отправляется сразу и именно для него; для нового сценария ничего не отправляется, пока его не правили.
 *
 * Состояние формы — локальное: ответ сервера обновляет итоги, а не то, что пользователь сейчас набирает.
 */
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isApiError, type ApiError } from '@/api/client'
import { announce } from '@/shared/lib/a11y'
import { formatDuration, formatNumber } from '@/shared/lib/format'
import { parseDecimalInput } from '@/shared/lib/number-input'
import { STATUS_TEXT } from '@/shared/ui'
import { afterScenarioSaved, mergeScenario, saveScenario, type Scenario } from './api'
import {
  applyEdit,
  applyPreset,
  getAt,
  isNullable,
  NUMBER_PATHS,
  resetOverride,
  SPEED_PATH,
  toCalcInputs,
  type CalcInputs,
  type InputPath,
  type NumberPath,
  type PresetId,
  type Tariffs,
  type WeatherPreset,
} from './inputs'

export const SAVE_DELAY_MS = 400

export type EditorPhase = 'idle' | 'waiting' | 'saving'

/** Дрон из справочника: значения, которые видны, пока переопределения нет. */
export interface ReferenceDrone {
  speed_kmh: number
  tariffs: Tariffs
}

interface Local {
  /** Расчёт и сценарий, к которым относятся входы: сохранение идёт по ним, а не по текущим свойствам. */
  orderId: string
  sid: string | null
  inputs: CalcInputs | null
  /** Текст числовых полей, которые пользователь правил. Остальные показывают значение входов. */
  texts: Partial<Record<NumberPath, string>>
  /** Ошибки разбора на клиенте. */
  clientErrors: Partial<Record<string, string>>
}

function initLocal(orderId: string, scenario: Scenario | null): Local {
  return { orderId, sid: scenario?.id ?? null, inputs: toCalcInputs(scenario?.inputs), texts: {}, clientErrors: {} }
}

const sameTarget = (a: Pick<Local, 'orderId' | 'sid'>, b: Pick<Local, 'orderId' | 'sid'>) => a.orderId === b.orderId && a.sid === b.sid

const KNOWN_PATHS: readonly string[] = [...NUMBER_PATHS, 'weather.preset', 'weather.precipitation', 'infrastructure.charging_site']

export interface ScenarioEditor {
  scenario: Scenario | null
  inputs: CalcInputs | null
  phase: EditorPhase
  /** Итоги устарели относительно того, что на экране (ждём, сохраняем или в полях ошибки). */
  busy: boolean
  /** Ошибки полей по путям входов: клиентские и 422 сервера. */
  errors: Partial<Record<string, string>>
  /** Есть ошибки у полей: сценарий не пересчитан с тем, что на экране. */
  hasFieldErrors: boolean
  /** Ошибка сохранения, не относящаяся к конкретному полю (нет связи, 422 по полю вне сравнения…). */
  saveError: ApiError | Error | null
  text: (path: NumberPath) => string
  setNumber: (path: NumberPath, raw: string) => void
  setValue: (path: InputPath, value: unknown) => void
  setPreset: (preset: PresetId) => void
  reset: (what: 'speed' | 'tariffs') => void
  retry: () => void
}

export function useScenarioEditor(options: {
  orderId: string
  scenario: Scenario | null
  referenceDrone: ReferenceDrone | null
  presets: readonly WeatherPreset[]
}): ScenarioEditor {
  const { orderId, scenario, referenceDrone, presets } = options
  const client = useQueryClient()

  const sid = scenario?.id ?? null
  const [local, setLocal] = useState<Local>(() => initLocal(orderId, scenario))
  const localRef = useRef(local)
  // До эффекта смены сценария (ниже) форма уже показывает входы нового сценария — без записи состояния в рендере.
  const current = sameTarget(local, { orderId, sid })
  const freshView = useMemo(() => (current ? null : initLocal(orderId, scenario)), [current, orderId, scenario])
  const view = freshView ?? local

  const [phase, setPhase] = useState<EditorPhase>('idle')
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState<ApiError | Error | null>(null)

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inFlight = useRef(false)
  /** Снимки, ждущие окончания идущего сохранения: последний по каждому сценарию. */
  const queued = useRef(new Map<string, Local>())
  const scenarioRef = useRef(scenario)
  scenarioRef.current = scenario
  const targetRef = useRef({ orderId, sid })
  targetRef.current = { orderId, sid }
  const ctxRef = useRef({ referenceTariffs: referenceDrone?.tariffs ?? null })
  ctxRef.current = { referenceTariffs: referenceDrone?.tariffs ?? null }

  /**
   * Отправить входы `snapshot` (по умолчанию — текущие) для их расчёта и сценария. Пока идёт запрос, следующий
   * снимок ждёт в очереди и уходит сразу после ответа — со своим сценарием, даже если на экране уже другой.
   */
  const flush = useCallback(function flushSnapshot(snapshot: Local = localRef.current) {
    const { orderId: oid, sid: target, inputs } = snapshot
    if (!target || !inputs) return
    if (inFlight.current) {
      queued.current.set(`${oid}\u0000${target}`, snapshot)
      return
    }
    inFlight.current = true
    setPhase('saving')
    // Ответ по сценарию, который уже не на экране, обновляет кэш, но не ошибки и объявления нового.
    const stillShown = () => sameTarget(localRef.current, snapshot)
    saveScenario(oid, target, inputs)
      .then((detail) => {
        mergeScenario(client, oid, detail, target)
        afterScenarioSaved(client, oid)
        if (!stillShown()) return
        setServerErrors({})
        setSaveError(null)
        const saved = detail.scenarios.find((s) => s.id === target)
        const drone = saved?.result?.vehicles.drone
        if (drone) {
          announce(
            `Сценарий «${saved?.name ?? ''}» пересчитан: дрон — ${STATUS_TEXT[drone.status].full.toLowerCase()}, доставка ${formatDuration(drone.last_forward_delivery_s)}`,
          )
        }
      })
      .catch((error: unknown) => {
        if (!stillShown()) return
        if (isApiError(error) && error.code === 'validation_error') {
          const byField: Record<string, string> = {}
          const other: string[] = []
          for (const f of error.fields) {
            const path = f.path.replace(/^inputs\./, '')
            if (KNOWN_PATHS.includes(path)) byField[path] ??= f.message
            else other.push(f.message)
          }
          setServerErrors(byField)
          setSaveError(other.length || !error.fields.length ? new Error([error.message, ...other].join(': ')) : null)
        } else {
          setServerErrors({})
          setSaveError(error instanceof Error ? error : new Error(String(error)))
        }
      })
      .finally(() => {
        inFlight.current = false
        const [next] = queued.current
        if (next) {
          queued.current.delete(next[0])
          flushSnapshot(next[1])
          return
        }
        setPhase(timer.current ? 'waiting' : 'idle')
      })
  }, [client])

  const schedule = useCallback(
    (next: Local) => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      if (Object.keys(next.clientErrors).length > 0) {
        setPhase(inFlight.current ? 'saving' : 'idle')
        return
      }
      setPhase(inFlight.current ? 'saving' : 'waiting')
      timer.current = setTimeout(() => {
        timer.current = null
        flush()
      }, SAVE_DELAY_MS)
    },
    [flush],
  )

  // Сменился сценарий: отложенная правка прежнего уходит сразу для него, форма — из сохранённых входов нового.
  // Таймер снят, поэтому через 400 мс для нового сценария ничего не отправится.
  useEffect(() => {
    const prev = localRef.current
    if (sameTarget(prev, { orderId, sid })) return
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
      flush(prev)
    }
    const fresh = initLocal(orderId, scenarioRef.current)
    localRef.current = fresh
    setLocal(fresh)
    setServerErrors({})
    setSaveError(null)
    if (!inFlight.current) setPhase('idle')
  }, [orderId, sid, flush])

  // Уход со страницы с отложенной правкой — отправить её сразу, а не потерять.
  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current)
        timer.current = null
        flushRef.current(localRef.current)
      }
    },
    [],
  )

  const update = useCallback(
    (fn: (prev: Local) => Local, touched: string) => {
      const prev = localRef.current
      if (!prev.inputs || !sameTarget(prev, targetRef.current)) return
      const next = fn(prev)
      localRef.current = next
      setLocal(next)
      setServerErrors((e) => {
        if (!(touched in e)) return e
        const copy = { ...e }
        delete copy[touched]
        return copy
      })
      schedule(next)
    },
    [schedule],
  )

  const setNumber = useCallback(
    (path: NumberPath, raw: string) =>
      update((prev) => {
        const texts = { ...prev.texts, [path]: raw }
        const clientErrors = { ...prev.clientErrors }
        const n = parseDecimalInput(raw)
        let inputs = prev.inputs!
        if (n === null && !isNullable(path)) clientErrors[path] = 'Укажите значение'
        else if (n !== null && Number.isNaN(n)) clientErrors[path] = 'Введите число'
        else {
          delete clientErrors[path]
          inputs = applyEdit(inputs, path, n, ctxRef.current)
        }
        return { ...prev, inputs, texts, clientErrors }
      }, path),
    [update],
  )

  const setValue = useCallback(
    (path: InputPath, value: unknown) =>
      update((prev) => ({ ...prev, inputs: applyEdit(prev.inputs!, path, value, ctxRef.current) }), path),
    [update],
  )

  /** Сменить погоду целиком: поля погоды показывают новые значения, их ошибки снимаются. */
  const setPreset = useCallback(
    (preset: PresetId) =>
      update((prev) => {
        const keep = preset === 'custom'
        const texts = keep ? prev.texts : dropPrefix(prev.texts, 'weather.')
        const clientErrors = keep ? prev.clientErrors : dropPrefix(prev.clientErrors, 'weather.')
        return { ...prev, inputs: applyPreset(prev.inputs!, preset, presets), texts, clientErrors }
      }, 'weather.preset'),
    [update, presets],
  )

  const reset = useCallback(
    (what: 'speed' | 'tariffs') =>
      update((prev) => {
        const prefix = what === 'speed' ? SPEED_PATH : 'vehicle_overrides.drone.tariffs.'
        return {
          ...prev,
          inputs: resetOverride(prev.inputs!, what),
          texts: dropPrefix(prev.texts, prefix),
          clientErrors: dropPrefix(prev.clientErrors, prefix),
        }
      }, what === 'speed' ? SPEED_PATH : 'vehicle_overrides.drone.tariffs'),
    [update],
  )

  const text = useCallback(
    (path: NumberPath): string => {
      const typed = view.texts[path]
      if (typed !== undefined) return typed
      const value = displayValue(view.inputs, path, referenceDrone)
      return typeof value === 'number' ? formatNumber(value, { maxFraction: 6 }) : ''
    },
    [view, referenceDrone],
  )

  // Ошибки сервера по полям тоже означают: на экране не то, что сохранено и посчитано.
  const shownServerErrors = freshView ? {} : serverErrors
  const hasFieldErrors = Object.keys(view.clientErrors).length > 0 || Object.keys(shownServerErrors).length > 0
  return {
    scenario,
    inputs: view.inputs,
    phase,
    busy: phase !== 'idle' || hasFieldErrors,
    errors: { ...shownServerErrors, ...view.clientErrors },
    hasFieldErrors,
    saveError: freshView ? null : saveError,
    text,
    setNumber,
    setValue,
    setPreset,
    reset,
    retry: () => flush(),
  }
}

function dropPrefix<T extends Partial<Record<string, unknown>>>(obj: T, prefix: string): T {
  const out = { ...obj }
  for (const k of Object.keys(out)) if (k.startsWith(prefix)) delete out[k]
  return out
}

/**
 * Что показывает поле, пока его не правили. Скорость и тарифы без переопределения — значения справочника
 * (подписаны меткой происхождения); пустое поле тарифа в переопределении — «тарифа нет».
 */
export function displayValue(inputs: CalcInputs | null, path: NumberPath, ref: ReferenceDrone | null): number | null {
  if (!inputs) return null
  const od = inputs.vehicle_overrides.drone
  if (path === SPEED_PATH) return od?.speed_kmh ?? ref?.speed_kmh ?? null
  if (path.startsWith('vehicle_overrides.drone.tariffs.')) {
    const key = path.split('.').pop() as keyof Tariffs
    return od?.tariffs ? od.tariffs[key] : (ref?.tariffs[key] ?? null)
  }
  const v = getAt(inputs, path)
  return typeof v === 'number' ? v : null
}
