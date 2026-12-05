/**
 * Планирование, вкладка «Расчёт» (`/calc`, `/orders/:id`) — свободный расчёт (DESIGN §3.1, ARCHITECTURE §13.2).
 *
 * Левая панель — форма (CalcForm); правая — результаты (компоненты features/results со свойствами);
 * нижний лист — «Детали расчёта»; боковой лист — тарифы. Поток данных — useCalcWorkspace.
 *
 * «Рассчитать стоимость и доставку»: полная проверка → при ошибках фокус на первом ошибочном поле, запрос
 * не уходит; иначе расчёт сохраняется (`POST /orders` или `POST /orders/{id}/calculate`), адрес становится
 * `/orders/:id`, панели сворачиваются. «Сохранить» — то же без сворачивания; «Сохранить черновик» — без расчёта.
 * В журнал расчёт попадает только после «Подтвердить расчёт» (`POST /orders/{id}/confirm`) — вместе с выбранным
 * маршрутом дрона; пересчёт с другими входами снимает подтверждение.
 */
import { Calculator, CircleCheck, FileQuestion, Scale } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { isApiError, type ApiError } from '@/api/client'
import { PlanningTabs, Slot } from '@/app/shell'
import {
  ConditionsCard,
  DetailsSheet,
  DowntimeCard,
  DroneAdvantageCard,
  droneAdvantageSummary,
  ResultStatus,
  RouteCard,
  TariffsSheet,
  TransportCards,
  type CalculationResult,
  type DetailsTab,
  type Vehicle,
} from '@/features/results'
import { DeepSeekEstimateCard } from '@/features/ai/DeepSeekEstimateCard'
import { fieldErrorsActions } from '@/features/workspace/fieldErrors'
import { panelsActions } from '@/features/workspace/panels'
import { useWorkspace } from '@/features/workspace/store'
import { announce } from '@/shared/lib/a11y'
import { formatDuration } from '@/shared/lib/format'
import {
  Banner,
  Button,
  ButtonLink,
  EmptyState,
  type Mode,
  MODE_NAME,
  PanelBody,
  PanelFooter,
  PanelHeader,
  ProvenanceTag,
  Skeleton,
  SkeletonText,
  TextButton,
  toast,
} from '@/shared/ui'
import { useConfirmCalculation, useSaveCalculation, useSaveDraft } from './api'
import { CalcForm } from './CalcForm'
import { buildCalcInputs } from './draft'
import { useCalcWorkspace } from './useCalcWorkspace'

/**
 * «Подтвердить расчёт» — внизу правой панели, видна, как только есть результат. Несохранённый или изменённый
 * расчёт кнопка сначала рассчитывает и сохраняет, затем подтверждает.
 */
function ConfirmCalc({
  confirmed,
  pending,
  error,
  onConfirm,
}: {
  confirmed: boolean
  pending: boolean
  error: unknown
  onConfirm: () => void
}) {
  if (confirmed) {
    return (
      <p role="status" className="flex items-center gap-1.5 type-secondary text-ok">
        <CircleCheck aria-hidden className="size-4 shrink-0" />
        Расчёт подтверждён и записан в журнал
      </p>
    )
  }
  return (
    <div className="grid gap-1.5">
      <Button variant="primary" size="l" block loading={pending} onClick={onConfirm} icon={<CircleCheck aria-hidden className="size-4" />}>
        Подтвердить расчёт
      </Button>
      <p className="text-center text-[12px] leading-4 text-ink-3">Запишется в журнал вместе с выбранным маршрутом дрона</p>
      {error ? (
        <p role="alert" className="text-[12px] leading-4 font-[550] text-fail">
          {isApiError(error) ? error.message : 'Не удалось подтвердить расчёт'}
        </p>
      ) : null}
    </div>
  )
}

export function PlanningRoute() {
  const { id } = useParams()
  const routeOrderId = id ?? null
  const navigate = useNavigate()
  const w = useCalcWorkspace(routeOrderId)
  const setSelectedMode = useWorkspace((s) => s.setSelectedMode)
  const setDraft = useWorkspace((s) => s.setDraft)
  const saveCalc = useSaveCalculation()
  const saveDraft = useSaveDraft()
  const confirmCalc = useConfirmCalculation()
  const [formMessage, setFormMessage] = useState<string | null>(null)
  const [sheetTab, setSheetTab] = useState<DetailsTab>('compare')
  const [sheetOpen, setSheetOpen] = useState(false)
  const [tariffsOpen, setTariffsOpen] = useState(false)
  const [networkError, setNetworkError] = useState(false)

  const reference = w.reference.data ?? null
  const sources = reference?.sources ?? null
  const result = w.result
  const notFound = routeOrderId !== null && w.order.isError && isApiError(w.order.error) && w.order.error.code === 'not_found'
  const title = w.ready && routeOrderId && w.order.data ? w.order.data.title : 'Новый расчёт'

  // Ошибка расчёта — сообщение у формы; потеря связи — плашка под верхней строкой.
  useEffect(() => {
    if (w.previewError && isApiError(w.previewError) && w.previewError.isNetwork) setNetworkError(true)
    else if (w.result && w.source === 'preview') setNetworkError(false)
  }, [w.previewError, w.result, w.source])

  useAnnounceResult(result, w.source)

  // Сообщение под кнопкой снимается, когда черновик изменился.
  useEffect(() => setFormMessage(null), [w.draft])

  function validateForSubmit(): ReturnType<typeof buildCalcInputs> | null {
    fieldErrorsActions.reveal()
    if (fieldErrorsActions.hasErrors()) {
      fieldErrorsActions.focusFirst()
      setFormMessage('Исправьте поля, отмеченные красным')
      return null
    }
    const b = buildCalcInputs(useWorkspace.getState().draft)
    if (!b.ok) {
      setFormMessage(
        b.samePoints
          ? 'Выберите разные пункты отправления и назначения'
          : b.awaitingReference
            ? 'Загружаем значения справочника для выбранных точек — попробуйте через секунду'
            : 'Заполните все поля формы',
      )
      return null
    }
    return b
  }

  function onSaveError(error: unknown) {
    if (isApiError(error) && error.isNetwork) {
      setNetworkError(true)
      setFormMessage('Нет связи с сервером расчётов — введённые данные остались в форме')
      return
    }
    setFormMessage(describeError(error))
  }

  function confirmSaved(orderId: string) {
    confirmCalc.mutate(orderId, {
      onSuccess: (detail) => {
        useWorkspace.getState().markSaved(detail.id, detail.updated_at)
        toast({ title: 'Расчёт подтверждён', description: 'Записан в журнал' })
      },
    })
  }

  /** «Подтвердить расчёт»: актуальный сохранённый — сразу; иначе сначала рассчитать и сохранить. */
  function confirmCalculation() {
    if (statusState === 'saved' && w.orderId) confirmSaved(w.orderId)
    else calculate(false, confirmSaved)
  }

  function calculate(collapse: boolean, then?: (orderId: string) => void) {
    const b = validateForSubmit()
    if (!b || !b.ok) return
    const orderId = useWorkspace.getState().orderId
    saveCalc.mutate(
      { orderId, inputs: b.inputs },
      {
        onSuccess: (detail) => {
          useWorkspace.getState().markSaved(detail.id, detail.updated_at)
          fieldErrorsActions.conceal()
          setNetworkError(false)
          if (routeOrderId !== detail.id) navigate(`/orders/${detail.id}`)
          if (collapse) panelsActions.calculated()
          if (then) {
            then(detail.id)
            return
          }
          const saved = detail.scenarios.find((s) => s.kind === 'base')?.result ?? null
          const summary = droneAdvantageSummary(saved)
          const next = detail.status === 'confirmed' ? 'Подтверждение сохранено.' : 'Чтобы записать в журнал, подтвердите расчёт.'
          toast({ title: 'Расчёт выполнен', description: summary ? `${summary} ${next}` : next, duration: 2000 })
        },
        onError: onSaveError,
      },
    )
  }

  function saveAsDraft() {
    const s = useWorkspace.getState()
    saveDraft.mutate(
      { orderId: s.orderId, draft: s.draft },
      {
        onSuccess: (detail) => {
          useWorkspace.getState().markSaved(detail.id, detail.updated_at)
          setNetworkError(false)
          if (routeOrderId !== detail.id) navigate(`/orders/${detail.id}`)
          toast({ title: 'Черновик сохранён' })
        },
        onError: onSaveError,
      },
    )
  }

  function showReasons(mode: Mode) {
    setSelectedMode(mode)
    setSheetTab('risks')
    setSheetOpen(true)
  }

  // ── Состояние сохранения ────────────────────────────────────────────
  const scenario = w.savedScenario
  const statusState = w.source === 'saved' ? 'saved' : w.orderId && w.dirty ? 'dirty' : w.source === 'preview' ? 'preview' : 'empty'
  const topStatus = !w.orderId
    ? 'Не сохранён'
    : w.dirty
      ? 'Есть несохранённые изменения'
      : w.source === 'saved'
        ? w.order.data?.status === 'confirmed'
          ? 'Расчёт подтверждён'
          : 'Расчёт не подтверждён'
        : 'Черновик сохранён'

  // Записи справочника для листа тарифов (без переопределений).
  const baseVehicles: Record<Mode, Vehicle | null> = {
    drone: reference?.vehicles.find((v) => v.id === w.draft.drone_id) ?? null,
    car: reference?.vehicles.find((v) => v.mode === 'car') ?? null,
    helicopter: reference?.vehicles.find((v) => v.mode === 'helicopter') ?? null,
  }

  const loading = !reference || !w.ready

  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">{title}</span>
        <span className="flex shrink-0 items-center gap-1.5 type-secondary font-[450] text-ink-2">
          <span
            aria-hidden
            className={`size-2 rounded-pill ${w.orderId && !w.dirty ? 'bg-ok-dot' : w.orderId ? 'bg-risk' : 'bg-ink-4'}`}
          />
          {topStatus}
        </span>
      </Slot>

      {networkError ? (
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
                  setNetworkError(false)
                  void w.preview.query.refetch()
                }}
              >
                Повторить
              </Button>
            }
          >
            Введённые данные остаются в форме.
          </Banner>
        </Slot>
      ) : null}

      <Slot name="left">
        <PanelBody>
          <PlanningTabs active="calc" />
          <PanelHeader title={title} />
          {notFound ? (
            <EmptyState
              icon={<FileQuestion aria-hidden className="size-5" />}
              title="Расчёт не найден"
              action={
                <ButtonLink variant="primary" to="/calc">
                  Новый расчёт
                </ButtonLink>
              }
            >
              Возможно, его удалили. Откройте другой расчёт в <Link to="/journal" className="text-blue underline">журнале</Link>.
            </EmptyState>
          ) : loading ? (
            <div className="grid gap-3" aria-busy="true">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
              <SkeletonText lines={4} />
            </div>
          ) : (
            <CalcForm draft={w.draft} reference={reference} result={result} />
          )}
        </PanelBody>
        <PanelFooter>
          <Button
            variant="primary"
            size="l"
            block
            loading={saveCalc.isPending}
            disabled={loading || notFound}
            onClick={() => calculate(true)}
            icon={<Calculator aria-hidden className="size-4" />}
          >
            Рассчитать стоимость и доставку
          </Button>
          {formMessage ? (
            <p role="alert" className="text-center text-[12px] leading-4 font-[550] text-fail">
              {formMessage}
            </p>
          ) : null}
          <TextButton onClick={saveAsDraft} disabled={loading || notFound || saveDraft.isPending}>
            {saveDraft.isPending ? 'Сохраняем…' : 'Сохранить черновик'}
          </TextButton>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        <PanelBody>
          <PanelHeader title="Сравнение доставки" aside={<ProvenanceTag kind="synthetic" note="Расчёт по модели, не допуск к полёту" />} />
          {!notFound && !loading ? (
            <>
              <ResultStatus
                state={statusState}
                formulaVersion={scenario?.formula_version ?? result?.formula_version}
                calculatedAt={scenario?.calculated_at}
                pending={w.pending}
                onSave={() => calculate(false)}
                saving={saveCalc.isPending}
              />
              {w.serverChanged ? (
                <Banner
                  tone="risk"
                  role="status"
                  title="Расчёт изменён на сервере"
                >
                  <span className="grid justify-items-start gap-2">
                    Загрузка сохранённого заменит ваши несохранённые правки.
                    <Button size="m" onClick={w.reloadSaved}>
                      Загрузить сохранённый
                    </Button>
                  </span>
                </Banner>
              ) : null}
              {!result ? <NoResult w={w} /> : null}
              {w.previewError && !(isApiError(w.previewError) && w.previewError.isNetwork) ? (
                <Banner tone="fail" title="Расчёт не выполнен.">
                  {describeError(w.previewError)}
                </Banner>
              ) : null}
              {result ? <DroneAdvantageCard result={result} pending={w.pending} /> : null}
              {result || w.pending ? (
                <TransportCards
                  result={result}
                  selectedMode={w.selectedMode}
                  onSelectMode={setSelectedMode}
                  pending={w.pending}
                  carRoad={w.carRoad}
                  onShowReasons={showReasons}
                  sources={sources}
                  compareWithCar={false}
                />
              ) : null}
              <DowntimeCard
                result={result}
                mode={w.selectedMode}
                applies={w.draft.downtime_applies ?? true}
                rate={w.draft.downtime_rate_rub_per_min ?? null}
                onAppliesChange={(downtime_applies) => setDraft({ downtime_applies })}
                onRateChange={(downtime_rate_rub_per_min) => setDraft({ downtime_rate_rub_per_min })}
                rateProvenance={result?.resolved.provenance_map.downtime_rate_rub_per_min ?? null}
                pending={w.pending}
                sources={sources}
              />
              <DeepSeekEstimateCard inputs={w.build.ok && !w.fieldsInvalid ? w.build.inputs : null} orderId={w.orderId} />
              <ConditionsCard
                weather={w.draft.weather ?? null}
                infrastructure={w.draft.infrastructure ?? null}
                presets={reference.weather_presets}
                provenanceMap={result?.resolved.provenance_map ?? null}
                defaultInfrastructure={w.defaultInfra}
                onWeatherChange={(weather) => setDraft({ weather })}
                onInfrastructureChange={(infrastructure) => setDraft({ infrastructure })}
                sources={sources}
              />
              <RouteCard
                result={result}
                airRoute={w.airRoute}
                roadRoute={w.roadRoute}
                roadLoading={w.roadLoading}
                roadReason={w.carRoad.status === 'failed' ? w.carRoad.reason : null}
                onOpenTariffs={() => setTariffsOpen(true)}
                sources={sources}
              />
            </>
          ) : loading && !notFound ? (
            <div className="grid gap-2" aria-busy="true">
              <Skeleton className="h-28" rounded="card" />
              <Skeleton className="h-28" rounded="card" />
              <Skeleton className="h-28" rounded="card" />
            </div>
          ) : null}
        </PanelBody>
        {!notFound && !loading && (result || w.orderId) ? (
          <PanelFooter className="border-t border-sep">
            <ConfirmCalc
              confirmed={statusState === 'saved' && w.order.data?.status === 'confirmed'}
              pending={confirmCalc.isPending || saveCalc.isPending}
              error={confirmCalc.error}
              onConfirm={confirmCalculation}
            />
          </PanelFooter>
        ) : null}
      </Slot>

      <Slot name="bottom">
        <DetailsSheet
          result={result}
          selectedMode={w.selectedMode}
          tab={sheetTab}
          onTabChange={setSheetTab}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          sources={sources}
          pending={w.pending}
        />
      </Slot>

      {reference ? (
        <TariffsSheet
          open={tariffsOpen}
          onOpenChange={setTariffsOpen}
          vehicles={baseVehicles}
          overrides={w.draft.vehicle_overrides ?? { drone: null, car: null, helicopter: null }}
          onOverridesChange={(vehicle_overrides) => setDraft({ vehicle_overrides })}
          sources={sources}
        />
      ) : null}
    </>
  )
}

/** Почему результата нет: форма не заполнена, ошибки, одинаковые пункты, идёт первый расчёт. */
function NoResult({ w }: { w: ReturnType<typeof useCalcWorkspace> }) {
  if (w.pending) return null
  let text = 'Заполните форму — здесь появится сравнение дрона, автомобиля и вертолёта.'
  if (!w.build.ok && w.build.samePoints) text = 'Выберите разные пункты отправления и назначения — расчёт не выполняется.'
  else if (!w.build.ok && w.build.awaitingReference) text = 'Загружаем значения справочника для выбранных точек…'
  else if (w.build.ok && w.fieldsInvalid) text = 'Исправьте поля с ошибками — расчёт обновится сам.'
  return (
    <EmptyState icon={<Scale aria-hidden className="size-5" />} title="Результатов пока нет">
      {text}
    </EmptyState>
  )
}

function describeError(error: unknown): string {
  if (isApiError(error)) {
    const e = error as ApiError
    const fields = e.fields.map((f) => f.message)
    return fields.length ? `${e.message}: ${fields.slice(0, 3).join('; ')}` : e.message
  }
  return 'Не удалось выполнить расчёт'
}

/** «Расчёт обновлён: рекомендуется дрон, 27 мин» — одной фразой (DESIGN §8). */
function useAnnounceResult(result: CalculationResult | null, source: string) {
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!result) return
    const key = `${result.calculated_at}|${source}`
    if (last.current === key) return
    const first = last.current === null
    last.current = key
    if (first) return
    const mode = result.recommendation.mode
    announce(
      mode
        ? `Расчёт обновлён: рекомендуется ${MODE_NAME[mode].toLowerCase()}, ${formatDuration(result.vehicles[mode].last_forward_delivery_s)}`
        : `Расчёт обновлён: ${result.recommendation.reason}`,
    )
  }, [result, source])
}
