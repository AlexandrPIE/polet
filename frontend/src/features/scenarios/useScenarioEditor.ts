/**
 * Редактор одного столбца сравнения (DESIGN §3.3).
 *
 * Правка поля → отложенное (~400 мс) сохранение `PUT /orders/{id}/scenarios/{sid}` → пересчёт на сервере.
 * - Запросы одного столбца идут строго по очереди: новая правка во время сохранения отправится сразу после него,
 *   с последними входами. Так ответы не обгоняют друг друга.
 * - Пока ждём или сохраняем — `busy`: итоги столбца приглушены.
 * - Поле с ошибкой разбора (не число, пустое обязательное) не отправляется; 422 сервера раскладывается по полям.
 * - Ушли со страницы до истечения задержки — сохранение отправляется сразу.
 *
 * Состояние формы — локальное: ответ сервера обновляет итоги, а не то, что пользователь сейчас набирает.
 */
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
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
  sid: string | null
  inputs: CalcInputs | null
  /** Текст числовых полей, которые пользователь правил. Остальные показывают значение входов. */
  texts: Partial<Record<NumberPath, string>>
  /** Ошибки разбора на клиенте. */
  clientErrors: Partial<Record<string, string>>
}

function initLocal(scenario: Scenario | null): Local {
  return { sid: scenario?.id ?? null, inputs: toCalcInputs(scenario?.inputs), texts: {}, clientErrors: {} }
}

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

  const [local, setLocal] = useState<Local>(() => initLocal(scenario))
  const localRef = useRef(local)
  // Сменился сценарий (создан осторожный, открыт другой расчёт) — форма заново из сохранённых входов.
  if ((scenario?.id ?? null) !== local.sid) {
    const fresh = initLocal(scenario)
    localRef.current = fresh
    setLocal(fresh)
  }

  const [phase, setPhase] = useState<EditorPhase>('idle')
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState<ApiError | Error | null>(null)

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inFlight = useRef(false)
  const again = useRef(false)
  const ctxRef = useRef({ referenceTariffs: referenceDrone?.tariffs ?? null })
  ctxRef.current = { referenceTariffs: referenceDrone?.tariffs ?? null }
  const scenarioName = scenario?.name ?? ''

  const flush = useCallback(() => {
    const { sid, inputs } = localRef.current
    if (!sid || !inputs) return
    if (inFlight.current) {
      again.current = true
      return
    }
    inFlight.current = true
    setPhase('saving')
    saveScenario(orderId, sid, inputs)
      .then((detail) => {
        mergeScenario(client, orderId, detail, sid)
        afterScenarioSaved(client, orderId)
        setServerErrors({})
        setSaveError(null)
        const drone = detail.scenarios.find((s) => s.id === sid)?.result?.vehicles.drone
        if (drone) {
          announce(
            `Сценарий «${scenarioName}» пересчитан: дрон — ${STATUS_TEXT[drone.status].full.toLowerCase()}, доставка ${formatDuration(drone.last_forward_delivery_s)}`,
          )
        }
      })
      .catch((error: unknown) => {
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
        if (again.current) {
          again.current = false
          flush()
          return
        }
        setPhase(timer.current ? 'waiting' : 'idle')
      })
  }, [client, orderId, scenarioName])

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

  // Уход со страницы с отложенной правкой — отправить её сразу, а не потерять.
  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current)
        timer.current = null
        flushRef.current()
      }
    },
    [],
  )

  const update = useCallback(
    (fn: (prev: Local) => Local, touched: string) => {
      const prev = localRef.current
      if (!prev.inputs) return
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
      const typed = local.texts[path]
      if (typed !== undefined) return typed
      const value = displayValue(local.inputs, path, referenceDrone)
      return typeof value === 'number' ? formatNumber(value, { maxFraction: 6 }) : ''
    },
    [local, referenceDrone],
  )

  // Ошибки сервера по полям тоже означают: на экране не то, что сохранено и посчитано.
  const hasFieldErrors = Object.keys(local.clientErrors).length > 0 || Object.keys(serverErrors).length > 0
  return {
    scenario,
    inputs: local.inputs,
    phase,
    busy: phase !== 'idle' || hasFieldErrors,
    errors: { ...serverErrors, ...local.clientErrors },
    hasFieldErrors,
    saveError,
    text,
    setNumber,
    setValue,
    setPreset,
    reset,
    retry: flush,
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
