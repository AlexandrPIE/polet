/**
 * Карточки журнала (DESIGN §3.2): план рейса и сохранённый расчёт.
 * Наведение и фокус внутри карточки сообщают журналу её маршрут — карта подсвечивает его.
 */
import { Activity, FolderOpen, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, type FocusEvent, type ReactNode } from 'react'
import { isApiError } from '@/api/client'
import type { Point, Reference } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { formatAt, formatDateTime, NO_DATA } from '@/shared/lib/format'
import { Banner, Button, Card, MODE_NAME, ModeIcon, SimulationTag, StatusChip, type Mode } from '@/shared/ui'
import type { OrderSummary, PlanSummary } from './api'
import { InlineConfirm } from './InlineConfirm'
import {
  droneRouteText,
  forwardLine,
  PLAN_STATUS_TEXT,
  returnLine,
  routeLine,
  vehicleName,
  type DroneRouteRecord,
  type PlanStatus,
} from './labels'

/** Маршрут карточки для подсветки на карте. */
export interface RoutePreview {
  originId: string
  destinationId: string
  mode: Mode
}

interface PreviewHandlers {
  onPreview: (route: RoutePreview | null) => void
}

/** Наведение и фокус на карточке → подсветка маршрута; уход курсора и фокуса → снять. */
function previewProps(route: RoutePreview | null, onPreview: PreviewHandlers['onPreview']) {
  return {
    onMouseEnter: () => onPreview(route),
    onMouseLeave: (e: { currentTarget: HTMLElement }) => {
      if (!e.currentTarget.contains(document.activeElement)) onPreview(null)
    },
    onFocus: () => onPreview(route),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onPreview(null)
    },
  }
}

const PLAN_STATUS_CLASS: Record<PlanStatus, string> = {
  confirmed: 'bg-blue-soft text-blue',
  in_progress: 'bg-blue-soft text-blue',
  completed: 'bg-ok-bg text-ok',
  cancelled: 'bg-nodata-bg text-ink-3',
}

export function PlanStatusChip({ status }: { status: PlanStatus }) {
  return (
    <span
      className={cn(
        'inline-flex h-fit w-fit shrink-0 items-center rounded-pill px-2 py-[3px] text-[12px] leading-4 font-semibold whitespace-nowrap',
        PLAN_STATUS_CLASS[status],
      )}
    >
      {PLAN_STATUS_TEXT[status]}
    </span>
  )
}

function CardHead({ id, title, aside }: { id: string; title: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <h4 id={id} className="min-w-0 text-[14px] leading-5 font-semibold break-words text-ink">
        {title}
      </h4>
      {aside}
    </div>
  )
}

/**
 * Маршрут дрона, по которому посчитан расчёт: выбранный логистом или единственный. «Напрямую через зону без связи»
 * отмечен цветом риска. Нет записи (старый снимок, план не дроном) — строки нет.
 */
function DroneRouteLine({ route }: { route: DroneRouteRecord | null | undefined }) {
  if (!route) return null
  const risky = route.had_choice && route.route === 'direct'
  return (
    <p className="text-[13px] leading-[18px] text-ink-2">
      Маршрут дрона: <span className={cn('font-semibold', risky ? 'text-risk' : 'text-ink')}>{droneRouteText(route)}</span>
    </p>
  )
}

function Mono({ at }: { at: string | null | undefined }) {
  return (
    <time dateTime={at ?? undefined} className="type-mono text-ink">
      {formatAt(at)}
    </time>
  )
}

// ── План рейса ──────────────────────────────────────────────────────────

export function PlanCard({
  plan,
  reference,
  onOpen,
  onMonitor,
  onPreview,
}: {
  plan: PlanSummary
  reference: Reference | undefined
  onOpen: () => void
  onMonitor: () => void
} & PreviewHandlers) {
  const titleId = useId()
  const route: RoutePreview = { originId: plan.forward.origin_id, destinationId: plan.forward.destination_id, mode: plan.mode }
  const back =
    plan.return_request ? returnLine(plan.return_request) : plan.chosen === 'with_return' ? 'Обратно · с грузом' : returnLine(null)
  return (
    <Card as="article" aria-labelledby={titleId} className="gap-2" {...previewProps(route, onPreview)}>
      <CardHead id={titleId} title={`План № ${plan.id}`} aside={<PlanStatusChip status={plan.status} />} />
      <div className="flex min-w-0 items-center gap-2 text-[13px] leading-[18px] text-ink-2">
        <ModeIcon mode={plan.mode} chip />
        <span className="min-w-0 truncate">
          <span className="font-semibold text-ink">{MODE_NAME[plan.mode]}</span> · {vehicleName(reference, plan.vehicle_id)}
        </span>
      </div>
      <ul className="grid gap-0.5 text-[13px] leading-[18px] text-ink">
        <li>{forwardLine(plan.forward)}</li>
        <li className={cn(!plan.return_request && plan.chosen !== 'with_return' && 'text-ink-2')}>{back}</li>
      </ul>
      <DroneRouteLine route={plan.drone_route} />
      <p className="text-[13px] leading-[18px] text-ink-2">
        Старт <Mono at={plan.start_at} /> · транспорт свободен в <Mono at={plan.vehicle_free_at} />
      </p>
      <div className="flex flex-wrap gap-2 pt-0.5">
        <Button icon={<FolderOpen aria-hidden className="size-4" />} onClick={onOpen} aria-label={`Открыть план № ${plan.id}`}>
          Открыть
        </Button>
        {plan.simulation ? (
          <Button
            icon={<Activity aria-hidden className="size-4" />}
            onClick={onMonitor}
            aria-label={`Мониторинг плана № ${plan.id}`}
          >
            Мониторинг
          </Button>
        ) : null}
      </div>
    </Card>
  )
}

// ── Сохранённый расчёт ──────────────────────────────────────────────────

export type OrderCardConfirm = { kind: 'delete' } | { kind: 'discard'; target: 'open' | 'monitor' } | null

export function OrderCard({
  order,
  points,
  confirm,
  opening,
  deleting,
  error,
  onOpen,
  onMonitor,
  onAskDelete,
  onConfirm,
  onCancelConfirm,
  onPreview,
}: {
  order: OrderSummary
  points: readonly Point[] | undefined
  /** Что сейчас подтверждается в этой карточке. */
  confirm: OrderCardConfirm
  opening: boolean
  deleting: boolean
  /** Ошибка последнего действия с этой карточкой (удаление, открытие). */
  error: unknown
  onOpen: () => void
  onMonitor: () => void
  onAskDelete: () => void
  onConfirm: () => void
  onCancelConfirm: () => void
} & PreviewHandlers) {
  const titleId = useId()
  const openRef = useRef<HTMLButtonElement>(null)
  const deleteRef = useRef<HTMLButtonElement>(null)
  const calc = order.last_calculation

  // Подтверждение закрыто — фокус возвращается на кнопку, которая его открыла (если фокус потерян).
  const prevConfirm = useRef<OrderCardConfirm>(confirm)
  useEffect(() => {
    const prev = prevConfirm.current
    prevConfirm.current = confirm
    if (!prev || confirm) return
    const active = document.activeElement
    if (active && active !== document.body) return
    ;(prev.kind === 'delete' ? deleteRef : openRef).current?.focus()
  }, [confirm])
  const route: RoutePreview | null =
    order.origin_id && order.destination_id
      ? { originId: order.origin_id, destinationId: order.destination_id, mode: calc?.recommended_mode ?? 'drone' }
      : null

  return (
    <Card as="article" aria-labelledby={titleId} className="gap-2" {...previewProps(route, onPreview)}>
      <CardHead id={titleId} title={order.title} aside={order.is_demo ? <SimulationTag>Демо-пример</SimulationTag> : null} />
      <p className="truncate text-[13px] leading-[18px] text-ink-2">{routeLine(points, order.origin_id, order.destination_id)}</p>
      {calc ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-[18px] text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            Дрон <StatusChip status={calc.vehicles.drone.status} short />
          </span>
          <span>
            Рекомендован:{' '}
            {calc.recommended_mode ? (
              <span className="font-semibold text-ink">{MODE_NAME[calc.recommended_mode]}</span>
            ) : (
              <span className="text-ink-3">{NO_DATA}</span>
            )}
          </span>
        </div>
      ) : (
        <p className="text-[13px] leading-[18px] text-ink-3">Черновик · расчёта ещё не было</p>
      )}
      <DroneRouteLine route={calc?.drone_route} />
      <p className="text-[12px] leading-4 text-ink-3">
        Изменён <time dateTime={order.updated_at}>{formatDateTime(order.updated_at)}</time>
      </p>

      {error ? (
        <Banner tone="fail" role="alert">
          {isApiError(error) ? error.message : 'Не удалось выполнить действие'}
        </Banner>
      ) : null}

      {confirm?.kind === 'delete' ? (
        <InlineConfirm
          title={`Удалить расчёт «${order.title}»?`}
          confirmLabel="Удалить"
          busy={deleting}
          onConfirm={onConfirm}
          onCancel={onCancelConfirm}
        >
          Сценарии и журнал симуляции этого расчёта будут удалены. Отменить удаление нельзя.
        </InlineConfirm>
      ) : confirm?.kind === 'discard' ? (
        <InlineConfirm
          title="В открытом расчёте есть несохранённые изменения"
          confirmLabel={confirm.target === 'monitor' ? 'Перейти без сохранения' : 'Открыть без сохранения'}
          confirmVariant="secondary"
          busy={opening}
          onConfirm={onConfirm}
          onCancel={onCancelConfirm}
        >
          Если открыть этот расчёт, изменения будут потеряны.
        </InlineConfirm>
      ) : (
        <div className="flex flex-wrap gap-2 pt-0.5">
          <Button
            ref={openRef}
            icon={<FolderOpen aria-hidden className="size-4" />}
            loading={opening}
            onClick={onOpen}
            aria-label={`Открыть расчёт «${order.title}»`}
          >
            Открыть
          </Button>
          {order.last_simulation ? (
            <Button
              icon={<Activity aria-hidden className="size-4" />}
              disabled={opening}
              onClick={onMonitor}
              aria-label={`Мониторинг расчёта «${order.title}»`}
            >
              Мониторинг
            </Button>
          ) : null}
          {order.is_demo ? null : (
            <Button
              ref={deleteRef}
              variant="ghost"
              icon={<Trash2 aria-hidden className="size-4" />}
              disabled={opening}
              onClick={onAskDelete}
              aria-label={`Удалить расчёт «${order.title}»`}
              className="ml-auto text-fail hover:text-fail"
            >
              Удалить
            </Button>
          )}
        </div>
      )}
    </Card>
  )
}
