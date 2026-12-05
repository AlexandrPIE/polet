/**
 * Поток свободного расчёта (ARCHITECTURE §13.2) — всё, что связывает стор черновика, справочники, сохранённый
 * расчёт и предварительный расчёт:
 *  1. `/orders/:id` — расчёт читается с сервера и загружается в черновик (`loadOrder`); несохранённые правки
 *     того же расчёта переживают перезагрузку страницы и не затираются. `/calc` — новый расчёт.
 *  2. Черновик дополняется значениями справочника (погода, инфраструктура точек, груз по умолчанию) без признака
 *     несохранённых изменений.
 *  3. Нет изменений и есть сохранённый результат по текущим входам — он и показывается, без запроса.
 *     Иначе — предварительный расчёт `POST /calculate` (300 мс, ключ — содержимое входа).
 */
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { retryRoadRoute, useAirRoute, useOrder, useReference, useRoadRoute } from '@/api/queries'
import { isApiError } from '@/api/client'
import { roadFailureReason } from '@/features/map/route'
import type { CarRoadState } from '@/features/results'
import { fieldErrorsActions, useHasFieldErrors } from '@/features/workspace/fieldErrors'
import { useWorkspace } from '@/features/workspace/store'
import { baseScenario, calcKeys, useCalcPreview, type CalculationResult } from './api'
import { buildCalcInputs, completionPatch, defaultInfrastructure } from './draft'

export type ResultSource = 'saved' | 'preview' | 'none'

export function useCalcWorkspace(routeOrderId: string | null) {
  const client = useQueryClient()
  const reference = useReference()
  const ws = useWorkspace(
    useShallow((s) => ({
      draft: s.draft,
      orderId: s.orderId,
      dirty: s.dirty,
      orderVersion: s.orderVersion,
      selectedMode: s.selectedMode,
    })),
  )
  const order = useOrder(routeOrderId)

  // ── 1. Загрузка сохранённого расчёта или новый расчёт ────────────────
  // Расчёт перечитывается при каждом открытии `/orders/:id` (staleTime 0) и после правок на других экранах
  // (сравнение сценариев инвалидирует запрос). Версия — `updated_at`: без правок черновик обновляется молча,
  // с правками — не затирается, интерфейс предлагает «Загрузить сохранённый».
  useEffect(() => {
    const s = useWorkspace.getState()
    if (routeOrderId === null) {
      // /calc — новый расчёт; черновик, привязанный к сохранённому, продолжает жизнь как новый.
      if (s.orderId !== null) s.detachOrder()
      return
    }
    const detail = order.data
    if (!detail || detail.id !== routeOrderId) return
    if (s.orderId !== detail.id) {
      s.loadOrder(detail)
      fieldErrorsActions.conceal()
    } else if (!s.dirty && s.orderVersion !== detail.updated_at) {
      s.loadOrder(detail)
    }
  }, [routeOrderId, order.data])

  const ready = routeOrderId === null || ws.orderId === routeOrderId
  /** Есть несохранённые правки, а сохранённый расчёт на сервере изменился (другой экран, другая вкладка). */
  const serverChanged =
    routeOrderId !== null &&
    ready &&
    ws.dirty &&
    order.data?.id === routeOrderId &&
    !order.isFetching &&
    order.data.updated_at !== ws.orderVersion
  const reloadSaved = () => {
    if (!order.data) return
    useWorkspace.getState().loadOrder(order.data)
    fieldErrorsActions.conceal()
  }

  // ── 2. Значения справочника для недостающих полей ────────────────────
  const o = ws.draft.origin_id ?? reference.data?.defaults.origin_id ?? null
  const d = ws.draft.destination_id ?? reference.data?.defaults.destination_id ?? null
  const air = useAirRoute(o, d)
  const airData = air.data && air.data.origin_id === o && air.data.destination_id === d ? air.data : null
  useEffect(() => {
    if (!ready || !reference.data) return
    const patch = completionPatch(ws.draft, reference.data, airData)
    if (Object.keys(patch).length > 0) useWorkspace.getState().fillDraft(patch)
  }, [ready, reference.data, ws.draft, airData])

  const points = reference.data?.points ?? []
  const origin = points.find((p) => p.id === o) ?? null
  const destination = points.find((p) => p.id === d) ?? null
  const defaultInfra = origin && destination && origin.id !== destination.id ? defaultInfrastructure(origin, destination, airData, ws.draft.drone_route ?? null) : null

  // ── 3. Результат: сохранённый или предварительный ────────────────────
  const build = useMemo(() => buildCalcInputs(ws.draft), [ws.draft])
  const fieldsInvalid = useHasFieldErrors()
  const scenario = ready && routeOrderId ? baseScenario(order.data) : null
  const savedResult: CalculationResult | null =
    scenario && !ws.dirty && scenario.result && scenario.result_matches_inputs ? scenario.result : null
  // Сохранённый расчёт ещё читается — без правок ждём его, а не считаем заново.
  const awaitingSaved = routeOrderId !== null && !ws.dirty && !order.data
  const previewInputs = ready && !savedResult && !awaitingSaved && build.ok && !fieldsInvalid ? build.inputs : null
  const preview = useCalcPreview(previewInputs)
  const result: CalculationResult | null = savedResult ?? (previewInputs ? (preview.data ?? null) : null)
  const source: ResultSource = savedResult ? 'saved' : result ? 'preview' : 'none'
  const pending = !savedResult && preview.waiting
  const previewError = previewInputs && preview.query.isError && !preview.query.isFetching ? preview.query.error : null

  // ── Дорожный маршрут для карточки автомобиля ─────────────────────────
  const road = useRoadRoute(o, d)
  const roadData = road.data && road.data.origin_id === o && road.data.destination_id === d ? road.data : null
  const carRoad: CarRoadState = {
    status:
      o && d && o !== d && (road.isPending || (road.isFetching && roadData?.status !== 'ok'))
        ? 'loading'
        : roadData && roadData.status !== 'ok'
          ? 'failed'
          : 'ready',
    reason: roadFailureReason(roadData, road.isError ? road.error : null),
    retrying: road.isFetching,
    onRetry:
      o && d
        ? () => {
            void retryRoadRoute(client, o, d)
              .catch(() => undefined)
              .finally(() => void client.invalidateQueries({ queryKey: calcKeys.all }))
          }
        : undefined,
  }

  return {
    reference,
    order,
    ready,
    serverChanged,
    reloadSaved,
    draft: ws.draft,
    orderId: ws.orderId,
    dirty: ws.dirty,
    selectedMode: ws.selectedMode,
    build,
    fieldsInvalid,
    result,
    source,
    pending,
    preview,
    previewError: previewError && isApiError(previewError) ? previewError : previewError ? new Error('Не удалось рассчитать') : null,
    savedScenario: scenario,
    airRoute: airData,
    roadRoute: roadData,
    roadLoading: road.isPending,
    carRoad,
    defaultInfra,
  }
}
