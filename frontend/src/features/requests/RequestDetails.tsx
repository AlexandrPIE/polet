/**
 * Правая панель: выбранная заявка (DESIGN §3.6). Метка приоритета и состояние; причина и потери;
 * груз; сроки; маршрут; происхождение. Действия:
 *  - открытая, отправитель — база: «Спланировать рейс» (→ `/requests/:id/plan`), «Изменить», «Отменить заявку»;
 *  - открытая, отправитель — площадка: пояснение (D21) и открытые заявки с базы на эту площадку
 *    с «Спланировать с № …»;
 *  - назначенная: «В плане № N» со ссылкой; изменить и отменить нельзя — «Сначала отмените план».
 */
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Clock, Inbox, Pencil, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { isApiError } from '@/api/client'
import { EMPTY_QUEUE_FILTERS, useRequest, useRequestQueue, type Point, type RequestRow } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { formatDeadlineDelta, formatMass, formatRubPerMin, isPresent, NO_DATA } from '@/shared/lib/format'
import {
  Banner,
  Button,
  Card,
  EmptyState,
  IconButton,
  PanelBody,
  PanelFooter,
  PanelHeader,
  PriorityChip,
  ProvenanceTag,
  RequestStateChip,
  SectionTitle,
  Skeleton,
  SkeletonText,
  toast,
} from '@/shared/ui'
import { refreshRequest, useCancelRequest } from './api'
import {
  baseIdOf,
  CARGO_KIND_TEXT,
  forwardRequestsFor,
  formatAtNear,
  formatPlaces,
  perUnitMass,
  pointName,
  pointShortName,
} from './display'

export function RequestDetails({
  requestId,
  points,
  clockAt,
  onEdit,
  onClose,
}: {
  requestId: number
  points: readonly Point[] | undefined
  clockAt: string | null | undefined
  onEdit: (request: RequestRow) => void
  onClose: () => void
}) {
  const query = useRequest(requestId)
  const request = query.data && query.data.id === requestId ? query.data : null

  const closeButton = (
    <IconButton label="Закрыть заявку, к сводке очереди" onClick={onClose} className="-mt-1 -mr-1">
      <X aria-hidden className="size-5" />
    </IconButton>
  )

  if (!request) {
    const notFound = isApiError(query.error) && query.error.code === 'not_found'
    return (
      <PanelBody>
        <PanelHeader title={`Заявка № ${requestId}`} aside={closeButton} />
        {query.isPending ? (
          <div className="grid gap-3" aria-busy>
            <Skeleton className="h-6 w-40" />
            <SkeletonText lines={4} />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : notFound ? (
          <EmptyState icon={<Inbox aria-hidden className="size-5" />} title={`Заявки № ${requestId} нет`} action={<Button onClick={onClose}>К очереди</Button>}>
            Возможно, номер набран с ошибкой.
          </EmptyState>
        ) : (
          <Banner
            tone="fail"
            role="alert"
            action={
              <Button onClick={() => void query.refetch()} loading={query.isFetching}>
                Повторить
              </Button>
            }
          >
            {isApiError(query.error) ? query.error.message : 'Не удалось загрузить заявку'}
          </Banner>
        )}
      </PanelBody>
    )
  }
  return <Loaded key={request.id} request={request} points={points} clockAt={clockAt} onEdit={onEdit} closeButton={closeButton} />
}

function Loaded({
  request: r,
  points,
  clockAt,
  onEdit,
  closeButton,
}: {
  request: RequestRow
  points: readonly Point[] | undefined
  clockAt: string | null | undefined
  onEdit: (request: RequestRow) => void
  closeButton: ReactNode
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const cancel = useCancelRequest(r.id)
  const [confirming, setConfirming] = useState(false)
  const [problem, setProblem] = useState<{ kind: 'version' | 'unavailable' | 'error'; message: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (confirming) confirmRef.current?.focus()
  }, [confirming])

  const baseId = baseIdOf(points)
  const fromBase = baseId !== null && r.origin_id === baseId
  const isOpen = r.state === 'open'
  const assigned = r.state === 'assigned' && r.plan_id !== null
  const overdue = isPresent(r.deadline_delta_s) && r.deadline_delta_s < 0

  async function doCancel() {
    setProblem(null)
    try {
      await cancel.mutateAsync(r.version)
      setConfirming(false)
      // Кнопки подтверждения исчезли — фокус на заголовок заявки, а не в никуда.
      headerRef.current?.focus()
      toast({ title: `Заявка № ${r.id} отменена`, tone: 'ok' })
    } catch (e) {
      setConfirming(false)
      if (isApiError(e) && e.code === 'version_conflict') setProblem({ kind: 'version', message: 'Заявку изменили в другой вкладке.' })
      else if (isApiError(e) && e.code === 'request_unavailable') {
        setProblem({ kind: 'unavailable', message: e.message })
        void refreshRequest(client, r.id).catch(() => undefined)
      } else setProblem({ kind: 'error', message: isApiError(e) ? e.message : 'Не удалось отменить заявку' })
    }
  }

  async function onRefresh() {
    setRefreshing(true)
    try {
      await refreshRequest(client, r.id)
      setProblem(null)
    } catch {
      setProblem({ kind: 'error', message: 'Не удалось перечитать заявку' })
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <>
      <PanelBody>
        <div ref={headerRef} tabIndex={-1} className="rounded-field outline-none">
        <PanelHeader
          title={`Заявка № ${r.id}`}
          aside={
            <>
              <ProvenanceTag kind={r.provenance.kind} note={r.provenance.note ?? undefined} asOf={r.provenance.as_of} />
              {closeButton}
            </>
          }
        />
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <PriorityChip priority={r.priority} />
          {assigned ? (
            <Link
              to={`/plans/${r.plan_id}`}
              className="inline-flex h-6 items-center gap-1 rounded-pill bg-blue-soft px-2 text-[12px] leading-4 font-semibold text-blue underline-offset-2 focus-ring hover:underline"
            >
              В плане № {r.plan_id}
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          ) : (
            <RequestStateChip state={r.state} />
          )}
          {r.plan_id !== null && !assigned ? (
            <Link to={`/plans/${r.plan_id}`} className="text-[12px] font-semibold text-blue underline-offset-2 focus-ring hover:underline">
              План № {r.plan_id}
            </Link>
          ) : null}
          {r.incident_id ? (
            <Link to={`/incidents/${r.incident_id}`} className="text-[12px] font-semibold text-blue underline-offset-2 focus-ring hover:underline">
              Из сообщения о происшествии № {r.incident_id}
            </Link>
          ) : null}
        </div>

        {problem ? (
          <Banner
            tone={problem.kind === 'version' ? 'risk' : 'fail'}
            role="alert"
            action={
              problem.kind === 'version' ? (
                <Button onClick={onRefresh} loading={refreshing}>
                  Обновить
                </Button>
              ) : undefined
            }
          >
            {problem.message}
          </Banner>
        ) : null}

        <ReasonBlock request={r} />

        {isOpen && !fromBase && baseId ? <FromSiteNote request={r} points={points} baseId={baseId} clockAt={clockAt} /> : null}

        <section aria-labelledby={`req-${r.id}-cargo`} className="grid gap-1.5">
          <h3 id={`req-${r.id}-cargo`} className="type-section text-ink">
            Груз
          </h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] leading-[18px]">
            <Term>Название</Term>
            <Value>{r.cargo.name}</Value>
            <Term>Тип</Term>
            <Value>{CARGO_KIND_TEXT[r.cargo.kind]}</Value>
            <Term>Масса</Term>
            <Value>{formatMass(r.cargo.weight_kg)}</Value>
            <Term>Мест</Term>
            <Value>{formatPlaces(r.cargo.units)}</Value>
            <Term>Масса места</Term>
            <Value>{perUnitMass(r.cargo.weight_kg, r.cargo.units) ?? NO_DATA}</Value>
            <Term>Делимость</Term>
            <Value>{r.cargo.divisible ? 'Можно делить по местам' : 'Неделимый — одним рейсом'}</Value>
          </dl>
        </section>

        <section aria-labelledby={`req-${r.id}-time`} className="grid gap-1.5">
          <h3 id={`req-${r.id}-time`} className="type-section text-ink">
            Сроки
          </h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] leading-[18px]">
            <Term>Готов</Term>
            <Value mono>{formatAtNear(r.ready_at, clockAt)}</Value>
            <Term>Доставить до</Term>
            <Value mono>{formatAtNear(r.deadline_at, clockAt)}</Value>
            <Term>{overdue ? 'Срок' : 'Остаток'}</Term>
            <Value>
              {isPresent(r.deadline_delta_s) ? (
                <span className={cn('inline-flex items-center gap-1', overdue && 'font-semibold text-fail')}>
                  {overdue ? <Clock aria-hidden className="size-3.5" /> : null}
                  {formatDeadlineDelta(r.deadline_delta_s)}
                </span>
              ) : (
                <span className="text-ink-3">не считается — заявка {r.state === 'cancelled' ? 'отменена' : r.state === 'delivered' ? 'доставлена' : 'в пути'}</span>
              )}
            </Value>
          </dl>
          <p className="type-hint">Время по часам сценария, местное, UTC+9</p>
        </section>

        <section aria-labelledby={`req-${r.id}-route`} className="grid gap-1.5">
          <h3 id={`req-${r.id}-route`} className="type-section text-ink">
            Маршрут
          </h3>
          <p className="text-[13px] leading-[18px] text-ink">
            {pointName(points, r.origin_id)} <span aria-label="в">→</span> {pointName(points, r.destination_id)}
          </p>
          {r.recipient_unit ? <p className="type-secondary text-ink-2">Получатель: {r.recipient_unit}</p> : null}
        </section>

        {assigned ? (
          <p className="type-secondary text-ink-2">
            Заявка закреплена за планом № {r.plan_id}. Изменить или отменить её нельзя — сначала отмените план.
          </p>
        ) : null}
      </PanelBody>

      <PanelFooter>
        {confirming ? (
          <div role="group" aria-labelledby={`req-${r.id}-confirm`} className="grid gap-2 rounded-card border border-fail-line bg-field p-3">
            <p id={`req-${r.id}-confirm`} className="text-[13px] leading-[18px] text-ink">
              Отменить заявку № {r.id}? Она уйдёт из очереди открытых; запись останется с состоянием «Отменена».
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Button ref={confirmRef} variant="danger" onClick={doCancel} loading={cancel.isPending}>
                Да, отменить
              </Button>
              <Button onClick={() => setConfirming(false)}>Не отменять</Button>
            </div>
          </div>
        ) : isOpen ? (
          <>
            {fromBase ? (
              <Button variant="primary" size="l" block onClick={() => navigate(`/requests/${r.id}/plan`)}>
                Спланировать рейс
              </Button>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <Button icon={<Pencil aria-hidden className="size-4" />} onClick={() => onEdit(r)}>
                Изменить
              </Button>
              <Button variant="danger" onClick={() => setConfirming(true)}>
                Отменить заявку
              </Button>
            </div>
          </>
        ) : assigned ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Button disabled aria-describedby={`req-${r.id}-locked`}>
                Изменить
              </Button>
              <Button variant="danger" disabled aria-describedby={`req-${r.id}-locked`}>
                Отменить заявку
              </Button>
            </div>
            <p id={`req-${r.id}-locked`} className="type-hint text-center">
              Сначала отмените план № {r.plan_id}
            </p>
          </>
        ) : (
          <p className="type-hint text-center">
            {r.state === 'cancelled' ? 'Заявка отменена — изменить её нельзя' : 'Заявка уже исполняется или доставлена — изменить её нельзя'}
          </p>
        )}
      </PanelFooter>
    </>
  )
}

function Term({ children }: { children: ReactNode }) {
  return <dt className="text-ink-3">{children}</dt>
}

function Value({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return <dd className={cn('min-w-0 text-ink', mono && 'type-mono text-[13px]')}>{children}</dd>
}

/** Блок причины: «Остановлен насос», «Потери 10 000 ₽/мин» (DESIGN §3.6). */
function ReasonBlock({ request: r }: { request: RequestRow }) {
  if (!r.reason && !r.causes_downtime) return null
  const emergency = r.priority === 'emergency'
  return (
    <Card tone={emergency && r.causes_downtime ? 'alert' : 'default'} className="gap-1">
      {r.reason ? <b className="text-[14px] leading-5 font-semibold text-ink">{r.reason}</b> : null}
      {r.causes_downtime ? (
        <p className="text-[13px] leading-[18px] text-ink-2">
          Производство простаивает · потери{' '}
          {isPresent(r.downtime_rate_rub_per_min) ? (
            <b className="font-semibold text-ink">{formatRubPerMin(r.downtime_rate_rub_per_min)}</b>
          ) : (
            <span className="text-ink-3">ставка: {NO_DATA.toLowerCase()}</span>
          )}
        </p>
      ) : (
        <p className="text-[13px] leading-[18px] text-ink-3">Простоя производства нет</p>
      )}
    </Card>
  )
}

/**
 * Отправитель — площадка (D21): транспорт базируется на базе, поэтому вывоз с площадки планируется
 * обратным грузом рейса с базы. Показываем открытые заявки с базы на эту площадку.
 */
function FromSiteNote({
  request,
  points,
  baseId,
  clockAt,
}: {
  request: RequestRow
  points: readonly Point[] | undefined
  baseId: string
  clockAt: string | null | undefined
}) {
  const navigate = useNavigate()
  const queue = useRequestQueue({ ...EMPTY_QUEUE_FILTERS, pointId: request.origin_id })
  const forwards = queue.data ? forwardRequestsFor(request, queue.data.items, baseId) : []
  const site = pointShortName(points, request.origin_id)
  return (
    <section aria-labelledby={`req-${request.id}-forwards`} className="grid gap-2">
      <Banner tone="info">Транспорт базируется на базе. Вывоз с площадки планируется обратным грузом рейса с базы</Banner>
      <SectionTitle>
        <span id={`req-${request.id}-forwards`}>Открытые заявки с базы на «{site}»</span>
      </SectionTitle>
      {queue.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : queue.isError ? (
        <Banner tone="fail" action={<Button onClick={() => void queue.refetch()}>Повторить</Button>}>
          Не удалось загрузить заявки
        </Banner>
      ) : forwards.length === 0 ? (
        <p className="type-secondary text-ink-2">
          Открытых заявок с базы на «{site}» нет. Создайте заявку на доставку с базы — тогда эту можно будет забрать обратным грузом.
        </p>
      ) : (
        <ul className="grid gap-2">
          {forwards.map((f) => (
            <li key={f.id}>
              <Card className="gap-1.5">
                <span className="flex items-center gap-2">
                  <b className="text-[13px] font-[650] text-ink">№ {f.id}</b>
                  <PriorityChip priority={f.priority} />
                </span>
                <span className="text-[13px] leading-[18px] text-ink-2">
                  {f.cargo.name} · до {formatAtNear(f.deadline_at, clockAt)}
                </span>
                <Button variant="secondary" block onClick={() => navigate(`/requests/${f.id}/plan`)}>
                  Спланировать с № {f.id}
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
