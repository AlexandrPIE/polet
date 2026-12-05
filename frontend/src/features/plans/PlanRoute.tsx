/**
 * Подтверждённый план (`/plans/:id`, DESIGN §3.8, ARCHITECTURE §15.6).
 *
 * Левая панель: статус плана словом, состав с номерами заявок и их состояниями, транспорт, старт,
 * «свободен в …», сохранённые итоги выбранного варианта, принятое опоздание. Действия: «Запустить симуляцию
 * рейса» / «Открыть мониторинг» (→ `/plans/:id/monitor`), «Отменить план» с подтверждением; после запуска
 * отмена недоступна с пояснением. Правая панель и нижний лист — сохранённый расчёт только для чтения:
 * числа из снимка на момент подтверждения, без пересчёта.
 */
import { ClipboardList, FileQuestion, Play } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { isApiError } from '@/api/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { planQuery, queryKeys, useReference, type Reference } from '@/api/queries'
import { Slot } from '@/app/shell'
import { PLAN_STATUS_TEXT } from '@/features/requests/display'
import { DetailsSheet, DowntimeCard, type DetailsTab, type ScheduleRow } from '@/features/results'
import { cn } from '@/shared/lib/cn'
import { formatAt } from '@/shared/lib/format'
import {
  Banner,
  Button,
  Card,
  EmptyState,
  MODE_NAME,
  PanelBody,
  PanelFooter,
  PanelHeader,
  ProvenanceTag,
  RequestStateChip,
  SectionTitle,
  Skeleton,
  SkeletonText,
  TextButton,
  toast,
} from '@/shared/ui'
import { useCancelPlan } from './api'
import { ComparisonTable } from './ComparisonTable'
import {
  cancelNotes,
  comparisonRows,
  diffLine,
  forwardLine,
  latenessLines,
  returnCargoOf,
  returnLine,
  variantTitle,
  type CancelNotes,
  type ReturnCargoRef,
} from './display'
import type { PlanDetail } from './selection'

export function PlanRoute() {
  const { id: idParam } = useParams()
  const planId = idParam && /^\d+$/.test(idParam) ? Number(idParam) : null
  // Пока рейс идёт в симуляции, состояния заявок меняются на сервере — перечитываем план.
  const plan = useQuery({
    ...planQuery(planId ?? 0),
    enabled: planId !== null,
    refetchInterval: (q) => (q.state.data?.status === 'in_progress' ? 3000 : false),
  })
  const reference = useReference()
  const detail = plan.data && plan.data.id === planId ? plan.data : null
  const notFound = planId === null || (plan.isError && isApiError(plan.error) && plan.error.code === 'not_found')

  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">План № {planId ?? '—'}</span>
        {detail ? <span className="type-secondary font-[450] text-ink-2">{PLAN_STATUS_TEXT[detail.status]}</span> : null}
      </Slot>
      {notFound ? (
        <Missing title="План не найден">Возможно, номер в адресе ошибочный или планы удалены сбросом демо.</Missing>
      ) : plan.isError && !detail ? (
        <Missing title="План не удалось прочитать" onRetry={() => void plan.refetch()}>
          {isApiError(plan.error) ? plan.error.message : 'Нет связи с сервером расчётов'}
        </Missing>
      ) : !detail || !reference.data ? (
        <Slot name="left">
          <PanelBody aria-busy="true">
            <PanelHeader eyebrow="План рейса" title={`План № ${planId}`} />
            <Skeleton className="h-24" rounded="card" />
            <SkeletonText lines={5} />
          </PanelBody>
        </Slot>
      ) : (
        <PlanView key={detail.id} detail={detail} reference={reference.data} />
      )}
    </>
  )
}

function PlanView({ detail, reference }: { detail: PlanDetail; reference: Reference }) {
  const navigate = useNavigate()
  const cancel = useCancelPlan(detail.id)
  const client = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [sheetTab, setSheetTab] = useState<DetailsTab>('compare')
  const [sheetOpen, setSheetOpen] = useState(false)
  const headerRef = useRef<HTMLDivElement>(null)

  const snapshot = detail.preview
  const chosen = detail.chosen === 'with_return' && snapshot.variants.with_return ? snapshot.variants.with_return : snapshot.variants.empty
  const result = chosen.result
  // Свой груз при подтверждении стал заявкой: показываем её номер (в снимке её ещё нет).
  const returnRef: ReturnCargoRef = detail.return_request
    ? { kind: 'request', id: detail.return_request.id, cargo: detail.return_request.cargo }
    : returnCargoOf(snapshot)
  const returnCargo = returnRef.kind === 'empty' ? null : returnRef.cargo
  const rows = comparisonRows({ empty: snapshot.variants.empty, withReturn: snapshot.variants.with_return, mode: detail.mode, returnCargo })
  const vehicleName = reference.vehicles.find((v) => v.id === detail.vehicle_id)?.name ?? detail.vehicle_id
  // Отмена возвращает в очередь все заявки плана, включая созданную из своего груза (по данным плана).
  const notes = cancelNotes(detail)
  const cancellable = detail.status === 'confirmed'
  const hasSimulation = detail.simulation !== null
  const lateness = detail.lateness_accepted ? latenessLines(snapshot) : []

  async function doCancel() {
    setProblem(null)
    try {
      const updated = await cancel.mutateAsync()
      setConfirming(false)
      headerRef.current?.focus()
      const after = cancelNotes(updated)
      toast({
        title: `План № ${updated.id} отменён`,
        description: [`${after.requests} снова в очереди открытыми.`, after.manualAfter].filter(Boolean).join(' '),
        tone: 'ok',
      })
    } catch (e) {
      setConfirming(false)
      if (isApiError(e) && e.code === 'plan_already_started') {
        setProblem('Рейс уже начат в симуляции — отменить план нельзя. Состояние плана обновлено.')
        void client.invalidateQueries({ queryKey: queryKeys.plan(detail.id) })
        void client.invalidateQueries({ queryKey: queryKeys.requests })
      } else setProblem(isApiError(e) ? e.message : 'Не удалось отменить план')
    }
  }

  const scheduleRows: ScheduleRow[] = [snapshot.variants.empty, snapshot.variants.with_return].flatMap((v) => {
    if (!v) return []
    const vr = v.result.vehicles[detail.mode]
    return [
      {
        key: v.kind,
        label: variantTitle(v.kind, returnRef),
        mode: detail.mode,
        status: vr.status,
        cycles: vr.cycles,
        note: vr.status === 'pass' ? null : 'Расписания нет: транспорт не проходит проверку модели или данных недостаточно',
      },
    ]
  })

  return (
    <>
      <Slot name="left">
        <PanelBody>
          <div ref={headerRef} tabIndex={-1} className="rounded-field outline-none">
            <PanelHeader
              eyebrow="План рейса"
              title={`План № ${detail.id}`}
              aside={<PlanStatusChip status={detail.status} />}
            />
          </div>

          {problem ? (
            <Banner tone="fail" role="alert">
              {problem}
            </Banner>
          ) : null}
          {detail.status === 'cancelled' ? (
            <Banner tone="info" role="status" title="План отменён.">
              {notes.requests} вернулись в очередь открытыми.
              {notes.manualAfter ? ` ${notes.manualAfter}` : ''}
            </Banner>
          ) : null}

          <Card className="gap-2.5" aria-label="Состав плана">
            <CompositionRow
              text={forwardLine(detail.forward)}
              state={<RequestStateChip state={detail.forward.state} />}
              to={`/requests/${detail.forward.id}`}
            />
            <CompositionRow
              text={returnLine(returnRef)}
              state={detail.return_request ? <RequestStateChip state={detail.return_request.state} /> : null}
              to={detail.return_request ? `/requests/${detail.return_request.id}` : null}
              muted={returnRef.kind === 'empty'}
            />
          </Card>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px] leading-[18px]">
            <dt className="text-ink-2">Транспорт</dt>
            <dd className="font-[550] text-ink">
              {MODE_NAME[detail.mode]} · {vehicleName}
            </dd>
            <dt className="text-ink-2">Старт</dt>
            <dd className="type-mono text-ink">{formatAt(detail.start_at)}</dd>
            <dt className="text-ink-2">Свободен</dt>
            <dd className="type-mono text-ink">{formatAt(detail.vehicle_free_at)}</dd>
          </dl>
          <p className="type-hint">Время — по часам сценария (модельное, стоит на месте).</p>

          {lateness.length ? (
            <Banner tone="risk" title="Принято опоздание.">
              {lateness.join('; ')}
            </Banner>
          ) : null}

          <section className="grid gap-1.5" aria-labelledby="plan-saved-totals">
            <SectionTitle aside={<ProvenanceTag kind="synthetic" note="Снимок расчёта на момент подтверждения; модель, не допуск к полёту" />}>
              <span id="plan-saved-totals">Сохранённые итоги · {variantTitle(chosen.kind, returnRef).toLowerCase()}</span>
            </SectionTitle>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-card border border-field-line bg-field p-3 text-[13px] leading-[18px]">
              {rows.map((row) => {
                const cell = detail.chosen === 'with_return' && row.withReturn ? row.withReturn : row.empty
                return (
                  <div key={row.key} className="contents">
                    <dt className="text-ink-2">{row.label}</dt>
                    <dd className={cn(cell.mono ? 'type-mono text-[13px]' : 'font-[550]', cell.tone === 'muted' ? 'text-ink-3' : cell.tone === 'risk' ? 'text-risk' : 'text-ink')}>
                      {cell.text}
                      {cell.note ? <span className="block text-[12px] font-semibold text-risk">{cell.note}</span> : null}
                    </dd>
                  </div>
                )
              })}
            </dl>
          </section>
        </PanelBody>
        <PanelFooter>
          {detail.status !== 'cancelled' ? (
            <Button
              variant="primary"
              size="l"
              block
              icon={<Play aria-hidden className="size-4" />}
              onClick={() => navigate(`/plans/${detail.id}/monitor`)}
            >
              {hasSimulation || detail.status !== 'confirmed' ? 'Открыть мониторинг' : 'Запустить симуляцию рейса'}
            </Button>
          ) : null}
          {confirming ? (
            <CancelConfirm
              notes={notes}
              busy={cancel.isPending}
              onConfirm={() => void doCancel()}
              onCancel={() => setConfirming(false)}
            />
          ) : detail.status !== 'cancelled' ? (
            <>
              <Button variant="danger" block disabled={!cancellable} onClick={() => setConfirming(true)}>
                Отменить план
              </Button>
              {!cancellable ? (
                <p className="text-center text-[12px] leading-4 font-[550] text-ink-2">
                  {detail.status === 'completed' ? 'Рейс выполнен в симуляции — отмена недоступна' : 'Рейс начат в симуляции — отменить план нельзя'}
                </p>
              ) : null}
            </>
          ) : null}
          <TextButton onClick={() => navigate('/')}>К очереди</TextButton>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        <PanelBody>
          <PanelHeader
            eyebrow="Сохранённый расчёт"
            title="Варианты плана"
            aside={<ProvenanceTag kind="synthetic" note="Снимок на момент подтверждения, не пересчитывается" />}
          />
          <ComparisonTable
            rows={rows}
            emptyTitle={variantTitle('empty', returnRef)}
            withReturnTitle={snapshot.variants.with_return ? variantTitle('with_return', returnRef) : null}
            chosen={detail.chosen}
            caption={`Сохранённые варианты плана № ${detail.id}`}
          />
          {snapshot.variants.with_return ? (
            <p className="type-secondary font-[550] text-ink tabular-nums">{diffLine(snapshot.comparison, returnCargo, detail.mode)}</p>
          ) : null}
          <DowntimeCard
            result={result}
            mode={detail.mode}
            applies={detail.forward.causes_downtime}
            rate={detail.forward.downtime_rate_rub_per_min}
            rateProvenance={result.resolved.provenance_map.downtime_rate_rub_per_min ?? detail.forward.provenance}
            sources={reference.sources}
          />
          <p className="type-hint">
            Формула расчёта {snapshot.formula_version}. Полная разбивка — в «Деталях расчёта» внизу.
          </p>
        </PanelBody>
      </Slot>

      <Slot name="bottom">
        <DetailsSheet
          result={result}
          selectedMode={detail.mode}
          tab={sheetTab}
          onTabChange={setSheetTab}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          startAt={detail.start_at}
          scheduleRows={scheduleRows}
          selectedScheduleKey={detail.chosen}
          sources={reference.sources}
        />
      </Slot>
    </>
  )
}

function PlanStatusChip({ status }: { status: PlanDetail['status'] }) {
  const tone =
    status === 'confirmed'
      ? 'bg-blue-soft text-blue'
      : status === 'in_progress'
        ? 'bg-risk-bg text-risk'
        : status === 'completed'
          ? 'bg-ok-bg text-ok'
          : 'bg-nodata-bg text-ink-3'
  return (
    <span className={cn('inline-flex h-6 items-center gap-1 rounded-pill px-2 text-[12px] leading-4 font-semibold', tone)}>
      <ClipboardList aria-hidden className="size-3.5" />
      {PLAN_STATUS_TEXT[status]}
    </span>
  )
}

function CompositionRow({ text, state, to, muted }: { text: string; state: ReactNode; to: string | null; muted?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-2">
      {to ? (
        <Link to={to} className="text-[13px] leading-[18px] font-semibold text-ink underline-offset-2 focus-ring hover:underline">
          {text}
        </Link>
      ) : (
        <span className={cn('text-[13px] leading-[18px] font-semibold', muted ? 'text-ink-2' : 'text-ink')}>{text}</span>
      )}
      {state}
    </div>
  )
}

function CancelConfirm({
  notes,
  busy,
  onConfirm,
  onCancel,
}: {
  notes: CancelNotes
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => cancelRef.current?.focus(), [])
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className="grid gap-2 rounded-field border border-field-line bg-field-strong p-2.5"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <p id={titleId} className="text-[13px] leading-[18px] font-semibold text-ink">
        Отменить план?
      </p>
      <p className="type-secondary text-ink-2">{notes.requests} вернутся в очередь открытыми.</p>
      {notes.manualBefore ? <p className="type-secondary text-ink-2">{notes.manualBefore}</p> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button ref={cancelRef} onClick={onCancel} disabled={busy}>
          Не отменять
        </Button>
        <Button variant="danger" loading={busy} onClick={onConfirm}>
          Отменить план
        </Button>
      </div>
    </div>
  )
}

function Missing({ title, children, onRetry }: { title: string; children?: ReactNode; onRetry?: () => void }) {
  return (
    <Slot name="left">
      <PanelBody>
        <PanelHeader eyebrow="План рейса" title="План" />
        <EmptyState
          icon={<FileQuestion aria-hidden className="size-5" />}
          title={title}
          action={
            <div className="grid justify-items-center gap-2">
              {onRetry ? <Button onClick={onRetry}>Повторить</Button> : null}
              <Link to="/" className="text-[13px] font-semibold text-blue underline-offset-2 focus-ring hover:underline">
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
