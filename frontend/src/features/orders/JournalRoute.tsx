/**
 * Режим «Журнал» (`/journal`, DESIGN §3.2): подтверждённые планы рейсов и сохранённые расчёты.
 *
 * - Планы — `GET /api/plans`: состояние словом, транспорт, туда/обратно, старт и освобождение транспорта;
 *   «Открыть» → `/plans/:id`, «Мониторинг» → `/plans/:id/monitor` (если есть симуляция).
 * - Расчёты — `GET /api/orders`: «Открыть» загружает расчёт в рабочее пространство (`loadOrder`) и ведёт
 *   на `/orders/:id`; «Мониторинг» — так же, но на `/orders/:id/monitor`; «Удалить» — с подтверждением.
 *   Демо-расчёт отмечен «Демо-пример», кнопки удаления у него нет; ответ 409 всё равно показывается.
 * - Карта показывает все точки без маршрута; наведение или фокус на карточке подсвечивает её маршрут.
 */
import { useQueryClient } from '@tanstack/react-query'
import { Plus, ScrollText } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useReference } from '@/api/queries'
import { Slot } from '@/app/shell'
import { MapScene } from '@/features/map/scene'
import { useWorkspace } from '@/features/workspace/store'
import { plural } from '@/shared/lib/format'
import {
  Banner,
  Button,
  EmptyState,
  PanelBody,
  PanelHeader,
  SectionTitle,
  Separator,
  Skeleton,
  toast,
} from '@/shared/ui'
import { fetchOrderDetail, useDeleteOrder, useOrdersList, usePlansList, type OrderSummary } from './api'
import { OrderCard, PlanCard, type OrderCardConfirm, type RoutePreview } from './cards'
import { isJournalOrder } from './labels'
import { InlineConfirm } from './InlineConfirm'

export function JournalRoute() {
  const [preview, setPreview] = useState<RoutePreview | null>(null)
  return (
    <>
      <Slot name="topbarCenter">
        <span>Журнал</span>
      </Slot>
      <Slot name="left">
        <JournalPanel onPreview={setPreview} />
      </Slot>
      {preview ? (
        <MapScene
          endpoints={{ originId: preview.originId, destinationId: preview.destinationId }}
          mode={preview.mode}
          highlight={[preview.originId, preview.destinationId]}
        />
      ) : null}
    </>
  )
}

/** Задержка подсветки: быстрый проход курсора по списку не дёргает камеру. */
const PREVIEW_DELAY_MS = 150

function useDelayedPreview(onPreview: (route: RoutePreview | null) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  return useCallback(
    (route: RoutePreview | null) => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => onPreview(route), PREVIEW_DELAY_MS)
    },
    [onPreview],
  )
}

export function JournalPanel({ onPreview }: { onPreview: (route: RoutePreview | null) => void }) {
  const preview = useDelayedPreview(onPreview)
  return (
    <PanelBody>
      <PanelHeader eyebrow="Журнал" title="Планы и расчёты" />
      <PlansSection onPreview={preview} />
      <Separator />
      <OrdersSection onPreview={preview} />
    </PanelBody>
  )
}

function ListSkeleton() {
  return (
    <div className="grid gap-2" aria-hidden>
      <Skeleton className="h-[132px]" rounded="card" />
      <Skeleton className="h-[132px]" rounded="card" />
    </div>
  )
}

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const message = error instanceof Error ? error.message : 'Не удалось загрузить список'
  return (
    <Banner
      tone="fail"
      role="alert"
      action={
        <Button variant="secondary" onClick={onRetry}>
          Повторить
        </Button>
      }
    >
      {message}
    </Banner>
  )
}

// ── Планы рейсов ─────────────────────────────────────────────────────────

function PlansSection({ onPreview }: { onPreview: (route: RoutePreview | null) => void }) {
  const navigate = useNavigate()
  const plans = usePlansList()
  const reference = useReference()
  const count = plans.data?.length ?? 0

  return (
    <section aria-label="Планы рейсов" className="grid gap-2.5">
      <SectionTitle hint={plans.data && count > 0 ? `${count} ${plural(count, ['план', 'плана', 'планов'])}` : undefined}>
        Планы рейсов
      </SectionTitle>
      {plans.isPending ? (
        <ListSkeleton />
      ) : plans.isError ? (
        <LoadError error={plans.error} onRetry={() => void plans.refetch()} />
      ) : count === 0 ? (
        <EmptyState icon={<ScrollText aria-hidden className="size-5" />} title="Подтверждённых планов пока нет">
          План появится здесь после подтверждения на вкладке «Заявки».
        </EmptyState>
      ) : (
        <ul className="grid gap-2" aria-label="Планы рейсов">
          {plans.data.map((plan) => (
            <li key={plan.id}>
              <PlanCard
                plan={plan}
                reference={reference.data}
                onOpen={() => navigate(`/plans/${plan.id}`)}
                onMonitor={() => navigate(`/plans/${plan.id}/monitor`)}
                onPreview={onPreview}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// ── Расчёты ──────────────────────────────────────────────────────────────

type OpenTarget = 'open' | 'monitor'

interface CardState {
  orderId: string
  confirm: OrderCardConfirm
  error: unknown
}

function OrdersSection({ onPreview }: { onPreview: (route: RoutePreview | null) => void }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const orders = useOrdersList()
  const reference = useReference()
  const deleteOrder = useDeleteOrder()
  const dirty = useWorkspace((s) => s.dirty)
  const loadOrder = useWorkspace((s) => s.loadOrder)
  const resetToDemo = useWorkspace((s) => s.resetToDemo)

  // Одна активная карточка: подтверждение или ошибка относятся к ней.
  const [card, setCard] = useState<CardState | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [confirmNew, setConfirmNew] = useState(false)

  const stateOf = (id: string) => (card?.orderId === id ? card : null)

  const open = async (order: OrderSummary, target: OpenTarget) => {
    setOpening(order.id)
    setCard(null)
    try {
      const detail = await fetchOrderDetail(client, order.id)
      loadOrder(detail)
      navigate(target === 'monitor' ? `/orders/${order.id}/monitor` : `/orders/${order.id}`)
    } catch (error) {
      setCard({ orderId: order.id, confirm: null, error })
    } finally {
      setOpening(null)
    }
  }

  const requestOpen = (order: OrderSummary, target: OpenTarget) => {
    if (dirty) setCard({ orderId: order.id, confirm: { kind: 'discard', target }, error: null })
    else void open(order, target)
  }

  const remove = (order: OrderSummary) => {
    deleteOrder.mutate(order.id, {
      onSuccess: () => {
        setCard(null)
        // Удалён расчёт, открытый в рабочем пространстве: черновик остаётся, но больше не привязан к нему.
        if (useWorkspace.getState().orderId === order.id) useWorkspace.setState({ orderId: null, dirty: true })
        toast({ title: 'Расчёт удалён', description: order.title })
      },
      onError: (error) => setCard({ orderId: order.id, confirm: null, error }),
    })
  }

  const startNew = () => {
    resetToDemo()
    navigate('/calc')
  }

  const journal = orders.data?.filter(isJournalOrder)
  const count = journal?.length ?? 0
  const newButton = (
    <Button
      variant="secondary"
      icon={<Plus aria-hidden className="size-4" />}
      onClick={() => (dirty ? setConfirmNew(true) : startNew())}
    >
      Новый расчёт
    </Button>
  )

  return (
    <section aria-label="Расчёты" className="grid gap-2.5">
      <SectionTitle
        hint={journal && count > 0 ? `${count} ${plural(count, ['расчёт', 'расчёта', 'расчётов'])}` : undefined}
        aside={count > 0 && !confirmNew ? newButton : undefined}
      >
        Расчёты
      </SectionTitle>
      {confirmNew ? (
        <InlineConfirm
          title="В открытом расчёте есть несохранённые изменения"
          confirmLabel="Начать новый расчёт"
          confirmVariant="secondary"
          onConfirm={() => {
            setConfirmNew(false)
            startNew()
          }}
          onCancel={() => setConfirmNew(false)}
        >
          Новый расчёт начнётся со значений по умолчанию, изменения будут потеряны.
        </InlineConfirm>
      ) : null}
      {orders.isPending ? (
        <ListSkeleton />
      ) : orders.isError ? (
        <LoadError error={orders.error} onRetry={() => void orders.refetch()} />
      ) : count === 0 ? (
        <EmptyState
          icon={<ScrollText aria-hidden className="size-5" />}
          title="Подтверждённых расчётов пока нет"
          action={confirmNew ? null : newButton}
        >
          Расчёт появится здесь после «Подтвердить расчёт»; черновик — после «Сохранить черновик».
        </EmptyState>
      ) : (
        <ul className="grid gap-2" aria-label="Расчёты">
          {(journal ?? []).map((order) => {
            const st = stateOf(order.id)
            return (
              <li key={order.id}>
                <OrderCard
                  order={order}
                  points={reference.data?.points}
                  confirm={st?.confirm ?? null}
                  error={st?.error ?? null}
                  opening={opening === order.id}
                  deleting={deleteOrder.isPending && deleteOrder.variables === order.id}
                  onOpen={() => requestOpen(order, 'open')}
                  onMonitor={() => requestOpen(order, 'monitor')}
                  onAskDelete={() => setCard({ orderId: order.id, confirm: { kind: 'delete' }, error: null })}
                  onConfirm={() => {
                    const c = st?.confirm
                    if (c?.kind === 'delete') remove(order)
                    else if (c?.kind === 'discard') void open(order, c.target)
                  }}
                  onCancelConfirm={() => setCard(null)}
                  onPreview={onPreview}
                />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
