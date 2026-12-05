/**
 * План рейса по заявке (`/requests/:id/plan`, DESIGN §3.7, ARCHITECTURE §13.2, §15.5–15.6).
 *
 * Левая панель: состав плана, «Обратный груз» (порожний · встречные заявки с вердиктом · свой груз),
 * старт, дрон, условия; «Рассчитать стоимость и доставку» дожидается свежего предпросмотра и сворачивает
 * панели. Правая панель: сравнение двух вариантов, карточки транспорта, простой, маршрут для выбранного
 * варианта; «Подтвердить план» — всегда внизу. Нижний лист — детали выбранного варианта, на ленте —
 * оба варианта.
 *
 * Источник чисел — `POST /plans/preview` (ключ — содержимое выбора, 300 мс, отмена устаревших запросов).
 * Сохраняет только «Подтвердить план» (`POST /plans`) с ключом идемпотентности из стора: один на неизменное
 * содержимое выбора, поэтому повторное нажатие и повтор после сетевой ошибки не создают второй план.
 */
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Calculator, FileQuestion } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { isApiError } from '@/api/client'
import { useAirRoute, useClock, useReference, useRequest, useRoadRoute, type Reference, type RequestRow } from '@/api/queries'
import { Slot } from '@/app/shell'
import { roadFailureReason } from '@/features/map/route'
import { refreshRequest } from '@/features/requests/api'
import { baseIdOf, parseRequestId, pointShortName } from '@/features/requests/display'
import { emptyRequestFields, SCENARIO_OFFSET_MIN, type FormErrors } from '@/features/requests/form'
import { localTimeCaption } from '@/features/requests/time'
import {
  ConditionsCard,
  DetailsSheet,
  DowntimeCard,
  RouteCard,
  TransportCards,
  type CarRoadState,
  type DetailsTab,
  type ScheduleRow,
} from '@/features/results'
import { panelsActions } from '@/features/workspace/panels'
import { useWorkspace } from '@/features/workspace/store'
import { announce } from '@/shared/lib/a11y'
import { cn } from '@/shared/lib/cn'
import { formatAt, formatMass, formatRub } from '@/shared/lib/format'
import {
  Banner,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  Field,
  type Mode,
  MODE_NAME,
  PanelBody,
  PanelFooter,
  PanelHeader,
  ProvenanceTag,
  REQUEST_STATE_TEXT,
  SectionTitle,
  Select,
  Separator,
  Skeleton,
  SkeletonText,
  TextField,
  TextLink,
  toast,
} from '@/shared/ui'
import { planKeys, refreshPlanInputs, useConfirmPlan, usePlanPreview, useReturnCandidates } from './api'
import { ComparisonTable } from './ComparisonTable'
import { classifyPlanError, type PlanErrorAction } from './conflicts'
import {
  comparisonRows,
  confirmGate,
  diffLine,
  forwardLine,
  latenessLines,
  latenessMark,
  noCandidatesText,
  returnCargoOf,
  returnLine,
  variantTitle,
  type ReturnCargoRef,
} from './display'
import { LatenessDialog } from './LatenessDialog'
import { ManualReturnForm } from './ManualReturnForm'
import { ReturnCargoPicker } from './ReturnCargoPicker'
import {
  buildPlanConfirm,
  buildPlanSelection,
  choiceForCandidate,
  defaultPlanScenario,
  EMPTY_CHOICE,
  isSelectable,
  manualToFields,
  radioValueOf,
  requestIdOfRadio,
  selectionKey,
  startAtFromInput,
  syncReturnChoice,
  type ManualReturn,
  type PlanPreview,
  type ReturnCandidate,
  type ReturnRadioValue,
} from './selection'

export function PlanPreviewRoute() {
  const { id: idParam } = useParams()
  const id = parseRequestId(idParam)
  const reference = useReference()
  const forwardQ = useRequest(id)
  const forward = forwardQ.data && forwardQ.data.id === id ? forwardQ.data : null
  const points = reference.data?.points
  const baseId = baseIdOf(points)

  const notFound = forwardQ.isError && isApiError(forwardQ.error) && forwardQ.error.code === 'not_found'
  const loading = id !== null && !notFound && (!reference.data || !forward)
  const plannable = forward !== null && forward.state === 'open' && baseId !== null && forward.origin_id === baseId

  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">План рейса · заявка № {id ?? '—'}</span>
        <span className="type-secondary font-[450] text-ink-2">Не подтверждён</span>
      </Slot>
      {id === null || notFound ? (
        <Unavailable title="Заявка не найдена">Возможно, номер в адресе ошибочный или заявку удалили сбросом демо.</Unavailable>
      ) : forwardQ.isError && !forward ? (
        <Unavailable title="Заявку не удалось прочитать" onRetry={() => void forwardQ.refetch()}>
          {isApiError(forwardQ.error) ? forwardQ.error.message : 'Нет связи с сервером расчётов'}
        </Unavailable>
      ) : loading || !reference.data || !forward ? (
        <Loading />
      ) : !plannable ? (
        <NotPlannable request={forward} reference={reference.data} />
      ) : (
        <PlanEditor key={forward.id} forward={forward} reference={reference.data} />
      )}
    </>
  )
}

// ── Редактор плана ───────────────────────────────────────────────────────

function PlanEditor({ forward, reference }: { forward: RequestRow; reference: Reference }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const clock = useClock()
  const offsetMin = clock.data?.utc_offset_min ?? SCENARIO_OFFSET_MIN
  const plan = useWorkspace(
    useShallow((s) => ({
      forwardRequestId: s.forwardRequestId,
      returnChoice: s.returnChoice,
      planScenario: s.planScenario,
      startAt: s.startAt,
      planMode: s.planMode,
    })),
  )
  const setPlan = useWorkspace((s) => s.setPlan)

  // Срез плана привязан к прямой заявке: другая заявка — чистый выбор (порожний возврат, условия по умолчанию).
  useEffect(() => {
    if (useWorkspace.getState().forwardRequestId !== forward.id) useWorkspace.getState().resetPlan(forward.id)
  }, [forward.id])
  const ready = plan.forwardRequestId === forward.id

  // ── Условия по умолчанию ─────────────────────────────────────────────
  const air = useAirRoute(forward.origin_id, forward.destination_id)
  const airData = air.data && air.data.origin_id === forward.origin_id && air.data.destination_id === forward.destination_id ? air.data : null
  const road = useRoadRoute(forward.origin_id, forward.destination_id)
  const roadData = road.data && road.data.origin_id === forward.origin_id && road.data.destination_id === forward.destination_id ? road.data : null
  const defaults = useMemo(
    () => defaultPlanScenario(reference, forward.origin_id, forward.destination_id, airData),
    [reference, forward.origin_id, forward.destination_id, airData],
  )
  useEffect(() => {
    if (ready && !plan.planScenario && defaults) setPlan({ planScenario: defaults })
  }, [ready, plan.planScenario, defaults, setPlan])

  // ── Свой груз ─────────────────────────────────────────────────────────
  const storedManual = ready && plan.returnChoice.kind === 'manual' ? plan.returnChoice.request : null
  const [manualOpen, setManualOpen] = useState(storedManual !== null)
  const [manualMounted, setManualMounted] = useState(storedManual !== null)
  const [manualPayload, setManualPayload] = useState<ManualReturn | null>(storedManual)
  const [revealKey, setRevealKey] = useState(0)
  const [serverErrors, setServerErrors] = useState<FormErrors | null>(null)
  const manualInitial = useMemo(
    () => (storedManual ? manualToFields(storedManual) : emptyRequestFields(clock.data, { cargo_kind: 'sample' })),
    // Начальные значения формы — один раз, когда форма впервые показана.
    [manualMounted],
  )
  const manualOpenRef = useRef(manualOpen)
  manualOpenRef.current = manualOpen
  const manualPending = manualOpen && manualPayload === null

  function onManualChange(payload: ManualReturn | null) {
    setManualPayload(payload)
    setServerErrors(null)
    if (payload && manualOpenRef.current) setPlan({ returnChoice: { kind: 'manual', request: payload } })
  }

  // ── Кандидаты ─────────────────────────────────────────────────────────
  const candidatesInput =
    ready && plan.planScenario
      ? { forwardId: forward.id, forwardVersion: forward.version, mode: plan.planMode, startAt: plan.startAt, scenario: plan.planScenario }
      : null
  const candidatesQ = useReturnCandidates(candidatesInput)
  const candidates = candidatesQ.data && candidatesQ.data.forward.id === forward.id ? candidatesQ.data : null
  const [returnNotice, setReturnNotice] = useState<{ message: string } | null>(null)

  // Свежий список: у выбранной заявки — актуальная версия; пропала из списка — порожний возврат.
  useEffect(() => {
    if (!candidates || candidatesQ.isPlaceholderData) return
    const s = useWorkspace.getState()
    if (s.forwardRequestId !== forward.id) return
    const r = syncReturnChoice(s.returnChoice, candidates.items)
    if (r.choice !== s.returnChoice) {
      setPlan({ returnChoice: r.choice })
      if (r.droppedId !== null) {
        setReturnNotice({ message: `Заявка № ${r.droppedId} больше недоступна для обратного рейса — выбран порожний возврат.` })
      }
    }
  }, [candidates, candidatesQ.isPlaceholderData, forward.id, setPlan])

  // ── Выбор и предпросмотр ──────────────────────────────────────────────
  const selection = useMemo(
    () =>
      ready
        ? buildPlanSelection({
            forward: { id: forward.id, version: forward.version },
            returnChoice: plan.returnChoice,
            mode: plan.planMode,
            startAt: plan.startAt,
            scenario: plan.planScenario,
            manualPending,
          })
        : null,
    [ready, forward.id, forward.version, plan.returnChoice, plan.planMode, plan.startAt, plan.planScenario, manualPending],
  )
  const selKey = selectionKey(selection)
  const preview = usePlanPreview(selection)
  const data: PlanPreview | null = preview.data && preview.data.forward.id === forward.id ? preview.data : null
  const previewFailed = selection !== null && !preview.waiting && preview.query.isError
  const previewIssue = previewFailed ? classifyPlanError(preview.query.error) : null

  const chosenKind: 'empty' | 'with_return' = data?.variants.with_return ? 'with_return' : 'empty'
  const chosen = data ? (data.variants.with_return ?? data.variants.empty) : null
  const result = chosen?.result ?? null

  const candidateOf = (rid: number): ReturnCandidate | undefined => candidates?.items.find((c) => c.request.id === rid)
  const returnRef: ReturnCargoRef = returnCargoOf(data, {
    request: plan.returnChoice.kind === 'request' ? candidateOf(plan.returnChoice.id)?.request : undefined,
    manual: manualOpen ? (manualPayload ?? undefined) : undefined,
  })

  // Ошибки предпросмотра, требующие действия сразу: бронь обратной заявки, ошибки полей своего груза.
  useEffect(() => {
    if (!previewFailed) return
    const a = classifyPlanError(preview.query.error)
    if (a.kind === 'manual_fields') setServerErrors(a.errors)
    else if (a.kind === 'unavailable' && a.target === 'return') dropReturn(a.message)
    else if (a.kind === 'unavailable') void refreshPlanInputs(client, forward.id)
  }, [preview.query.errorUpdatedAt, previewFailed])

  function dropReturn(message: string) {
    setManualOpen(false)
    setPlan({ returnChoice: EMPTY_CHOICE })
    setReturnNotice({ message })
    void client.invalidateQueries({ queryKey: planKeys.candidatesAll })
  }

  // ── Радиогруппа ───────────────────────────────────────────────────────
  const radioValue = radioValueOf(plan.returnChoice, manualOpen)
  function onRadio(v: ReturnRadioValue) {
    setReturnNotice(null)
    if (v === 'manual') {
      setManualOpen(true)
      setManualMounted(true)
      if (manualPayload) setPlan({ returnChoice: { kind: 'manual', request: manualPayload } })
      return
    }
    setManualOpen(false)
    if (v === 'empty') {
      setPlan({ returnChoice: EMPTY_CHOICE })
      return
    }
    const rid = requestIdOfRadio(v)
    const c = rid !== null ? candidateOf(rid) : undefined
    if (c && isSelectable(c)) setPlan({ returnChoice: choiceForCandidate(c) })
  }

  async function refreshCandidates() {
    setReturnNotice(null)
    await client.invalidateQueries({ queryKey: planKeys.candidatesAll })
  }

  // ── «Рассчитать стоимость и доставку» ─────────────────────────────────
  const [collapseWhenReady, setCollapseWhenReady] = useState(false)
  function calculate() {
    if (manualPending) {
      setRevealKey((k) => k + 1)
      return
    }
    setCollapseWhenReady(true)
  }
  useEffect(() => {
    if (!collapseWhenReady) return
    if (preview.fresh) {
      setCollapseWhenReady(false)
      panelsActions.calculated()
    } else if (previewFailed) setCollapseWhenReady(false)
  }, [collapseWhenReady, preview.fresh, previewFailed])

  // ── Подтверждение ─────────────────────────────────────────────────────
  const confirmM = useConfirmPlan()
  const [latenessOpen, setLatenessOpen] = useState(false)
  const [issue, setIssue] = useState<PlanErrorAction | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const lastAccept = useRef(false)
  useEffect(() => setIssue(null), [selKey])

  const gate = confirmGate({
    hasSelection: selection !== null,
    manualPending,
    waiting: preview.waiting,
    failed: previewFailed,
    preview: preview.fresh ? data : null,
  })

  function submit(acceptLateness: boolean) {
    if (manualPending) {
      setRevealKey((k) => k + 1)
      return
    }
    if (!selection || !data || !preview.fresh || !gate.enabled || confirmM.isPending) return
    if (gate.needsLatenessAcceptance && !acceptLateness) {
      setLatenessOpen(true)
      return
    }
    lastAccept.current = acceptLateness
    setIssue(null)
    const body = buildPlanConfirm(selection, {
      fingerprint: data.fingerprint,
      idempotencyKey: useWorkspace.getState().confirmKey,
      acceptLateness,
    })
    confirmM.mutate(body, {
      onSuccess: (detail) => {
        setLatenessOpen(false)
        toast({ title: `План № ${detail.id} подтверждён`, tone: 'ok' })
        navigate(`/plans/${detail.id}`)
        // Выбор израсходован: следующий план — с новым ключом.
        useWorkspace.getState().resetPlan(null)
      },
      onError: (e) => handleConfirmError(classifyPlanError(e)),
    })
  }

  function handleConfirmError(a: PlanErrorAction) {
    if (a.kind === 'lateness') {
      setLatenessOpen(true)
      return
    }
    setLatenessOpen(false)
    if (a.kind === 'unavailable' && a.target === 'return') {
      dropReturn(a.message)
      void client.invalidateQueries({ queryKey: ['requests'] })
      return
    }
    if (a.kind === 'unavailable') {
      // Прямую заявку забрали: перечитываем — экран покажет, в каком она плане.
      void refreshPlanInputs(client, forward.id)
      void refreshRequest(client, forward.id).catch(() => undefined)
    }
    if (a.kind === 'manual_fields') {
      setServerErrors(a.errors)
      if (a.other.length) setIssue({ kind: 'other', title: 'Проверьте данные', message: a.other.join('; ') })
      return
    }
    setIssue(a)
  }

  async function runIssueAction(a: PlanErrorAction) {
    if (a.kind === 'network') {
      submit(lastAccept.current)
      return
    }
    setRefreshing(true)
    try {
      await refreshPlanInputs(client, forward.id)
      setIssue(null)
    } finally {
      setRefreshing(false)
    }
  }

  // ── Объявление результата ─────────────────────────────────────────────
  const announced = useRef<string | null>(null)
  useEffect(() => {
    if (!preview.fresh || !data || !chosen) return
    if (announced.current === data.fingerprint) return
    const first = announced.current === null
    announced.current = data.fingerprint
    if (first) return
    const s = chosen.summary
    announce(
      s
        ? `Расчёт плана обновлён: ${MODE_NAME[plan.planMode].toLowerCase()} свободен в ${formatAt(s.vehicle_free_at)}, перевозка ${formatRub(s.cost_total_rub)}`
        : 'Расчёт плана обновлён: транспорт не проходит проверку модели',
    )
  }, [preview.fresh, data, chosen, plan.planMode])

  // ── Детали и дорожный маршрут ─────────────────────────────────────────
  const [sheetTab, setSheetTab] = useState<DetailsTab>('compare')
  const [sheetOpen, setSheetOpen] = useState(false)
  const carRoad: CarRoadState = {
    status: road.isPending || (road.isFetching && roadData?.status !== 'ok') ? 'loading' : roadData && roadData.status !== 'ok' ? 'failed' : 'ready',
    reason: roadFailureReason(roadData, road.isError ? road.error : null),
    retrying: road.isFetching,
  }
  const scheduleRows: ScheduleRow[] = data
    ? [data.variants.empty, data.variants.with_return].flatMap((v) => {
        if (!v) return []
        const vr = v.result.vehicles[plan.planMode]
        return [
          {
            key: v.kind,
            label: variantTitle(v.kind, returnRef),
            mode: plan.planMode,
            status: vr.status,
            cycles: vr.cycles,
            note: vr.status === 'pass' ? null : 'Расписания нет: транспорт не проходит проверку модели или данных недостаточно',
          },
        ]
      })
    : []

  const siteName = pointShortName(reference.points, forward.destination_id)
  const returnLabelId = useId()
  const pendingNumbers = preview.waiting && data !== null
  const networkDown =
    (previewIssue?.kind === 'network' || issue?.kind === 'network' || (candidatesQ.isError && isApiError(candidatesQ.error) && candidatesQ.error.isNetwork)) ?? false

  return (
    <>
      {networkDown ? (
        <Slot name="banner">
          <Banner
            tone="fail"
            floating
            role="alert"
            title="Нет связи с сервером расчётов"
            className="max-w-[500px]"
            action={
              <Button
                size="m"
                onClick={() => {
                  if (issue?.kind === 'network') submit(lastAccept.current)
                  else void refreshPlanInputs(client, forward.id)
                }}
              >
                Повторить
              </Button>
            }
          >
            Выбор плана сохранён.
          </Banner>
        </Slot>
      ) : null}

      <Slot name="left">
        <PanelBody>
          <PanelHeader eyebrow={`Заявка № ${forward.id}`} title="План рейса" />

          <Composition
            forward={forward}
            returnRef={returnRef}
            forwardLateS={chosen?.summary?.forward_late_s ?? null}
            returnLateS={chosen?.kind === 'with_return' ? (chosen.summary?.return_late_s ?? null) : null}
            returnDeadlineAt={
              data?.return_request?.deadline_at ??
              (plan.returnChoice.kind === 'request' ? candidateOf(plan.returnChoice.id)?.request.deadline_at : null) ??
              (manualOpen ? manualPayload?.deadline_at : null) ??
              null
            }
            vehicleName={reference.vehicles.find((v) => v.id === data?.vehicle_id)?.name ?? null}
            mode={plan.planMode}
            pending={pendingNumbers}
          />

          <section className="grid gap-2" aria-labelledby={returnLabelId}>
            <h3 id={returnLabelId} className="type-section text-ink">
              Обратный груз
            </h3>
            <ReturnCargoPicker
              labelId={returnLabelId}
              value={radioValue}
              onValueChange={onRadio}
              candidates={candidates?.items ?? null}
              loading={candidatesQ.isPending}
              pending={candidatesQ.isFetching}
              emptyText={noCandidatesText(siteName)}
              notice={
                returnNotice ? (
                  <ActionBanner tone="risk" message={returnNotice.message} actionLabel="Обновить кандидатов" onAction={() => void refreshCandidates()} />
                ) : candidatesQ.isError && !candidatesQ.isFetching ? (
                  <ActionBanner
                    tone="fail"
                    message={`Встречные заявки не загрузились: ${isApiError(candidatesQ.error) ? candidatesQ.error.message : 'ошибка'}`}
                    actionLabel="Повторить"
                    onAction={() => void candidatesQ.refetch()}
                  />
                ) : candidates && candidates.plan_blockers.length > 0 ? (
                  <Banner tone="fail">{candidates.plan_blockers.map((b) => b.message).join(' ')}</Banner>
                ) : null
              }
              manualForm={
                manualMounted ? (
                  <div hidden={!manualOpen}>
                    <ManualReturnForm
                      initial={manualInitial}
                      offsetMin={offsetMin}
                      cargoPresets={reference.cargo_presets}
                      onChange={onManualChange}
                      revealKey={revealKey}
                      serverErrors={serverErrors}
                    />
                  </div>
                ) : null
              }
            />
          </section>

          <Separator />

          <section className="grid gap-2" aria-label="Рейс">
            <SectionTitle hint="Транспорт плана выбирается карточкой справа">Рейс</SectionTitle>
            <StartField
              startAt={plan.startAt}
              clockAt={clock.data?.now_at ?? null}
              offsetMin={offsetMin}
              onCommit={(startAt) => setPlan({ startAt })}
            />
            <DroneField
              reference={reference}
              value={plan.planScenario?.drone_id ?? null}
              onChange={(drone_id) => plan.planScenario && setPlan({ planScenario: { ...plan.planScenario, drone_id } })}
            />
          </section>

          <ConditionsCard
            weather={plan.planScenario?.weather ?? null}
            infrastructure={plan.planScenario?.infrastructure ?? null}
            presets={reference.weather_presets}
            provenanceMap={result?.resolved.provenance_map ?? null}
            defaultInfrastructure={defaults?.infrastructure ?? null}
            onWeatherChange={(weather) => plan.planScenario && setPlan({ planScenario: { ...plan.planScenario, weather } })}
            onInfrastructureChange={(infrastructure) => plan.planScenario && setPlan({ planScenario: { ...plan.planScenario, infrastructure } })}
            sources={reference.sources}
          />
        </PanelBody>
        <PanelFooter>
          <Button
            variant={preview.fresh ? 'secondary' : 'primary'}
            size="l"
            block
            loading={collapseWhenReady}
            onClick={calculate}
            icon={<Calculator aria-hidden className="size-4" />}
          >
            Рассчитать стоимость и доставку
          </Button>
          <TextLink to={`/requests/${forward.id}`}>К очереди</TextLink>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        <PanelBody>
          <PanelHeader
            title="Сравнение вариантов"
            aside={<ProvenanceTag kind="synthetic" note="Расчёт по модели, не допуск к полёту" />}
          />

          {previewIssue && previewIssue.kind !== 'network' && previewIssue.kind !== 'manual_fields' && !(previewIssue.kind === 'unavailable' && previewIssue.target === 'return') ? (
            <IssueBanner issue={previewIssue} busy={refreshing} onAction={() => void runIssueAction(previewIssue)} />
          ) : null}

          {data && chosen ? (
            <Comparison data={data} mode={plan.planMode} returnRef={returnRef} chosenKind={chosenKind} pending={preview.waiting} />
          ) : preview.waiting || (selection === null && !manualPending) ? (
            <div className="grid gap-2" aria-busy="true">
              <Skeleton className="h-48" rounded="card" />
            </div>
          ) : manualPending ? (
            <EmptyState title="Заполните свой груз">Сравнение появится, когда поля своего груза пройдут проверку.</EmptyState>
          ) : null}

          {result ? (
            <>
              <TransportCards
                result={result}
                selectedMode={plan.planMode}
                onSelectMode={(planMode: Mode) => setPlan({ planMode })}
                pending={preview.waiting}
                carRoad={carRoad}
                onShowReasons={(mode) => {
                  setPlan({ planMode: mode })
                  setSheetTab('risks')
                  setSheetOpen(true)
                }}
                sources={reference.sources}
              />
              <DowntimeCard
                result={result}
                mode={plan.planMode}
                applies={forward.causes_downtime}
                rate={forward.downtime_rate_rub_per_min}
                rateProvenance={result.resolved.provenance_map.downtime_rate_rub_per_min ?? forward.provenance}
                pending={preview.waiting}
                sources={reference.sources}
              />
              <RouteCard
                result={result}
                airRoute={airData}
                roadRoute={roadData}
                roadLoading={road.isPending}
                roadReason={carRoad.status === 'failed' ? carRoad.reason : null}
                sources={reference.sources}
              />
            </>
          ) : null}
        </PanelBody>
        <PanelFooter>
          {issue && issue.kind !== 'network' ? <IssueBanner issue={issue} busy={refreshing} onAction={() => void runIssueAction(issue)} /> : null}
          <Button
            variant="primary"
            size="l"
            block
            disabled={!gate.enabled}
            aria-describedby={gate.reason ? 'plan-confirm-reason' : undefined}
            loading={confirmM.isPending}
            onClick={() => submit(false)}
          >
            Подтвердить план
          </Button>
          {gate.reason ? (
            <p
              id="plan-confirm-reason"
              className={cn('text-center text-[12px] leading-4 font-[550]', gate.enabled ? 'text-risk' : 'text-ink-2')}
              role="status"
            >
              {gate.reason}
            </p>
          ) : (
            <p className="text-center text-[12px] leading-4 text-ink-3">Закрепит заявки за транспортом; полёт не выполняется</p>
          )}
        </PanelFooter>
      </Slot>

      <Slot name="bottom">
        <DetailsSheet
          result={result}
          selectedMode={plan.planMode}
          tab={sheetTab}
          onTabChange={setSheetTab}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          startAt={data?.selection.start_at ?? null}
          scheduleRows={scheduleRows}
          selectedScheduleKey={chosenKind}
          sources={reference.sources}
          pending={preview.waiting}
        />
      </Slot>

      <LatenessDialog
        open={latenessOpen}
        onOpenChange={setLatenessOpen}
        lines={data ? latenessLines(data) : []}
        busy={confirmM.isPending}
        onAccept={() => submit(true)}
      />
    </>
  )
}

// ── Части экрана ─────────────────────────────────────────────────────────

function Composition({
  forward,
  returnRef,
  forwardLateS,
  returnLateS,
  returnDeadlineAt,
  vehicleName,
  mode,
  pending,
}: {
  forward: RequestRow
  returnRef: ReturnCargoRef
  forwardLateS: number | null
  returnLateS: number | null
  returnDeadlineAt: string | null
  vehicleName: string | null
  mode: Mode
  pending: boolean
}) {
  const fMark = latenessMark(forwardLateS)
  const rMark = returnRef.kind === 'empty' ? null : latenessMark(returnLateS)
  return (
    <Card className="gap-2" dimmed={pending} aria-label="Состав плана">
      <CompositionLine text={forwardLine(forward)} deadline={`до ${formatAt(forward.deadline_at)}`} mark={fMark} />
      <CompositionLine
        text={returnLine(returnRef)}
        deadline={returnRef.kind !== 'empty' && returnDeadlineAt ? `до ${formatAt(returnDeadlineAt)}` : null}
        mark={rMark}
        muted={returnRef.kind === 'empty'}
      />
      <p className="type-secondary text-ink-2">
        {MODE_NAME[mode]}
        {vehicleName ? ` · ${vehicleName}` : ''}
      </p>
    </Card>
  )
}

function CompositionLine({
  text,
  deadline,
  mark,
  muted,
}: {
  text: string
  deadline: string | null
  mark: { text: string; late: boolean } | null
  muted?: boolean
}) {
  return (
    <div className="grid gap-0.5">
      <span className={cn('text-[13px] leading-[18px] font-semibold', muted ? 'text-ink-2' : 'text-ink')}>{text}</span>
      {deadline || mark ? (
        <span className="flex flex-wrap items-center gap-x-2 text-[12px] leading-4">
          {deadline ? <span className="type-mono text-[12px] text-ink-2">{deadline}</span> : null}
          {mark ? <span className={cn('font-semibold', mark.late ? 'text-risk' : 'text-ok')}>{mark.text}</span> : null}
        </span>
      ) : null}
    </div>
  )
}

function Comparison({
  data,
  mode,
  returnRef,
  chosenKind,
  pending,
}: {
  data: PlanPreview
  mode: Mode
  returnRef: ReturnCargoRef
  chosenKind: 'empty' | 'with_return'
  pending: boolean
}) {
  const returnCargo = returnRef.kind === 'empty' ? null : returnRef.cargo
  const rows = comparisonRows({ empty: data.variants.empty, withReturn: data.variants.with_return, mode, returnCargo })
  const withTitle = data.variants.with_return ? variantTitle('with_return', returnRef) : null
  return (
    <section className="grid gap-2" aria-label="Сравнение вариантов плана">
      <ComparisonTable
        rows={rows}
        emptyTitle={variantTitle('empty', returnRef)}
        withReturnTitle={withTitle}
        chosen={chosenKind}
        pending={pending}
        caption={`Сравнение вариантов плана: ${MODE_NAME[mode].toLowerCase()}`}
      />
      {data.variants.with_return ? (
        <p className={cn('type-secondary font-[550] text-ink tabular-nums', pending && 'opacity-60')}>{diffLine(data.comparison, returnCargo, mode)}</p>
      ) : (
        <p className="type-secondary text-ink-3">Выберите обратный груз — появится второй вариант и цена решения.</p>
      )}
    </section>
  )
}

function IssueBanner({ issue, busy, onAction }: { issue: PlanErrorAction; busy: boolean; onAction: () => void }) {
  if (issue.kind === 'lateness' || issue.kind === 'manual_fields') return null
  const action = 'actionLabel' in issue ? issue.actionLabel : null
  const tone = issue.kind === 'stale' || issue.kind === 'version' ? 'risk' : 'fail'
  return <ActionBanner tone={tone} title={issue.title} message={issue.message} actionLabel={action} busy={busy} onAction={onAction} />
}

/** Плашка у места действия: текст, под ним одно действие (в узкой панели кнопка справа сжимает текст). */
function ActionBanner({
  tone,
  title,
  message,
  actionLabel,
  busy,
  onAction,
}: {
  tone: 'risk' | 'fail'
  title?: string
  message: string
  actionLabel: string | null
  busy?: boolean
  onAction: () => void
}) {
  return (
    <Banner tone={tone} role="alert" title={title}>
      <span className="grid justify-items-start gap-2">
        <span>{message}</span>
        {actionLabel ? (
          <Button size="m" loading={busy} onClick={onAction}>
            {actionLabel}
          </Button>
        ) : null}
      </span>
    </Banner>
  )
}

function StartField({
  startAt,
  clockAt,
  offsetMin,
  onCommit,
}: {
  startAt: string | null
  clockAt: string | null
  offsetMin: number
  onCommit: (startAt: string | null) => void
}) {
  const shown = formatAt(startAt ?? clockAt)
  const [text, setText] = useState(shown)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setText(shown), [shown])
  function commit() {
    const r = startAtFromInput(text, clockAt, offsetMin)
    if (!r.ok) {
      setError(r.message)
      return
    }
    setError(null)
    onCommit(r.startAt)
  }
  return (
    <Field
      label="Старт"
      hint={startAt === null ? `По часам сценария · ${localTimeCaption(offsetMin)}` : localTimeCaption(offsetMin)}
      error={error ?? undefined}
      labelAside={
        startAt !== null ? (
          <button type="button" className="text-[12px] font-semibold text-blue focus-ring" onClick={() => onCommit(null)}>
            По часам сценария
          </button>
        ) : undefined
      }
    >
      <TextField
        value={text}
        inputMode="numeric"
        autoComplete="off"
        placeholder="ЧЧ:ММ"
        className="type-mono"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          }
        }}
      />
    </Field>
  )
}

function DroneField({ reference, value, onChange }: { reference: Reference; value: string | null; onChange: (id: string) => void }) {
  const options = reference.vehicles
    .filter((v) => v.mode === 'drone')
    .map((v) => ({ value: v.id, label: `${v.name} · до ${formatMass(v.payload_kg)}` }))
  return (
    <Field label="Дрон" hint="Для варианта «дрон»; автомобиль и вертолёт — из справочника">
      <Select options={options} value={value ?? undefined} onValueChange={onChange} placeholder="Загружаем…" disabled={!value} />
    </Field>
  )
}

// ── Когда план не строится ───────────────────────────────────────────────

function NotPlannable({ request, reference }: { request: RequestRow; reference: Reference }) {
  const baseId = baseIdOf(reference.points)
  const fromBase = baseId !== null && request.origin_id === baseId
  if (request.state !== 'open') {
    return (
      <Unavailable
        title={request.plan_id !== null ? `Заявка № ${request.id} уже в плане № ${request.plan_id}` : `Заявка № ${request.id}: ${REQUEST_STATE_TEXT[request.state].toLowerCase()}`}
        link={request.plan_id !== null ? { to: `/plans/${request.plan_id}`, label: `Открыть план № ${request.plan_id}` } : undefined}
        backTo={`/requests/${request.id}`}
      >
        План строится только для открытой заявки.
      </Unavailable>
    )
  }
  if (!fromBase) {
    return (
      <Unavailable title="План с площадки не строится" backTo={`/requests/${request.id}`}>
        Транспорт базируется на базе. Вывоз с площадки планируется обратным грузом рейса с базы — откройте заявку, чтобы
        увидеть подходящие рейсы.
      </Unavailable>
    )
  }
  return <Unavailable title="План недоступен" backTo={`/requests/${request.id}`} />
}

function Unavailable({
  title,
  children,
  link,
  backTo = '/requests',
  onRetry,
}: {
  title: string
  children?: ReactNode
  link?: { to: string; label: string }
  backTo?: string
  onRetry?: () => void
}) {
  return (
    <Slot name="left">
      <PanelBody>
        <PanelHeader eyebrow="План рейса" title="Рейс не планируется" />
        <EmptyState
          icon={<FileQuestion aria-hidden className="size-5" />}
          title={title}
          action={
            <div className="grid justify-items-center gap-2">
              {link ? (
                <ButtonLink variant="primary" to={link.to} icon={<ArrowRight aria-hidden className="size-4" />}>
                  {link.label}
                </ButtonLink>
              ) : null}
              {onRetry ? <Button onClick={onRetry}>Повторить</Button> : null}
              <Link to={backTo} className="text-[13px] font-semibold text-blue underline-offset-2 focus-ring hover:underline">
                К очереди
              </Link>
            </div>
          }
        >
          {children}
        </EmptyState>
      </PanelBody>
    </Slot>
  )
}

function Loading() {
  return (
    <>
      <Slot name="left">
        <PanelBody aria-busy="true">
          <PanelHeader eyebrow="План рейса" title="Загружаем заявку…" />
          <Skeleton className="h-24" rounded="card" />
          <SkeletonText lines={4} />
        </PanelBody>
      </Slot>
      <Slot name="right">
        <PanelBody aria-busy="true">
          <Skeleton className="h-48" rounded="card" />
          <Skeleton className="h-28" rounded="card" />
        </PanelBody>
      </Slot>
    </>
  )
}
