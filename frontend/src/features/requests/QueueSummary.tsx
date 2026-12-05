/**
 * Правая панель без выбранной заявки — сводка очереди (DESIGN §3.6): сколько открытых по приоритетам,
 * ближайший срок, подсказка «Выберите заявку в списке или на карте», ниже — планы в работе.
 * Числа — из ответов API (`GET /requests` без фильтров — только открытые; `GET /plans?status=…`).
 */
import { ArrowRight, Clock, ListChecks } from 'lucide-react'
import { Link } from 'react-router'
import { EMPTY_QUEUE_FILTERS, useRequestQueue, type Point } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { Banner, Button, Card, EmptyState, MODE_NAME, PanelBody, PanelHeader, PriorityChip, SectionTitle, Skeleton } from '@/shared/ui'
import { useActivePlans } from './api'
import { deadlineInfo, PLAN_STATUS_TEXT, PRIORITY_ORDER, routeLine, summarizeQueue } from './display'

export function QueueSummaryPanel({ points }: { points: readonly Point[] | undefined }) {
  const queue = useRequestQueue(EMPTY_QUEUE_FILTERS)
  const plans = useActivePlans()
  const clockAt = queue.data?.clock.now_at
  const summary = queue.data ? summarizeQueue(queue.data.items) : null
  const nearest = summary?.nearest ?? null
  const nearestDeadline = nearest ? deadlineInfo(nearest, clockAt) : null

  return (
    <PanelBody>
      <PanelHeader eyebrow="Заявка не выбрана" title="Сводка очереди" />

      {queue.isPending ? (
        <Skeleton className="h-28 w-full" />
      ) : queue.isError || !summary ? (
        <Banner tone="fail" role="alert" action={<Button onClick={() => void queue.refetch()}>Повторить</Button>}>
          Нет связи с сервером расчётов
        </Banner>
      ) : (
        <Card className="gap-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="type-secondary text-ink-2">Открытых заявок</span>
            <b className="type-big text-ink tabular-nums">{summary.total}</b>
          </div>
          <ul aria-label="Открытые по приоритетам" className="grid gap-1">
            {PRIORITY_ORDER.map((p) => (
              <li key={p} className="flex items-center justify-between gap-3">
                <PriorityChip priority={p} />
                <span className="text-[13px] leading-[18px] font-semibold text-ink tabular-nums">{summary.byPriority[p]}</span>
              </li>
            ))}
          </ul>
          {nearest && nearestDeadline ? (
            <div className="grid gap-0.5 border-t border-sep pt-2">
              <span className="type-label">Ближайший срок</span>
              <Link
                to={`/requests/${nearest.id}`}
                className="rounded-[6px] text-[13px] leading-[18px] font-semibold text-ink underline-offset-2 focus-ring hover:text-blue hover:underline"
              >
                № {nearest.id} · {nearest.cargo.name}
              </Link>
              <span className={cn('inline-flex items-center gap-1 text-[13px] leading-[18px]', nearestDeadline.overdue ? 'font-semibold text-fail' : 'text-ink-2')}>
                {nearestDeadline.overdue ? <Clock aria-hidden className="size-3.5" /> : null}
                <span className="type-mono text-[12px]">{nearestDeadline.until}</span>
                {nearestDeadline.delta ? <span>· {nearestDeadline.delta}</span> : null}
              </span>
            </div>
          ) : null}
        </Card>
      )}

      <EmptyState icon={<ListChecks aria-hidden className="size-5" />} title="Выберите заявку в списке или на карте">
        Клик по точке на карте оставит в очереди заявки этой площадки.
      </EmptyState>

      <SectionTitle>Планы в работе</SectionTitle>
      {plans.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : plans.isError ? (
        <Banner tone="fail" action={<Button onClick={() => void plans.refetch()}>Повторить</Button>}>
          Не удалось загрузить планы
        </Banner>
      ) : plans.data.length === 0 ? (
        <p className="type-secondary text-ink-2">Подтверждённых планов пока нет. Выберите заявку и спланируйте рейс.</p>
      ) : (
        <ul className="grid gap-2">
          {plans.data.map((p) => (
            <li key={p.id}>
              <Link
                to={`/plans/${p.id}`}
                className="grid gap-0.5 rounded-card border border-field-line bg-field px-3 py-2.5 focus-ring hover:border-(--glass-line) hover:bg-field-strong"
              >
                <span className="flex items-center gap-2">
                  <b className="text-[14px] leading-5 font-[650] text-ink">План № {p.id}</b>
                  <span className="rounded-pill bg-blue-soft px-2 py-[3px] text-[12px] leading-4 font-semibold text-blue">
                    {PLAN_STATUS_TEXT[p.status]}
                  </span>
                  <span className="flex-1" />
                  <ArrowRight aria-hidden className="size-4 text-ink-3" />
                </span>
                <span className="text-[13px] leading-[18px] text-ink-2">
                  Туда № {p.forward.id} · {routeLine(p.forward, points)}
                </span>
                <span className="text-[13px] leading-[18px] text-ink-2">
                  {p.return_request
                    ? `Обратно № ${p.return_request.id} · ${p.return_request.cargo.name}`
                    : p.chosen === 'with_return'
                      ? 'Обратно · свой груз'
                      : 'Обратно · порожний'}
                </span>
                <span className="type-hint">{MODE_NAME[p.mode]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </PanelBody>
  )
}
