/**
 * Планирование, вкладка «Заявки» (`/`, `/requests/:id`; DESIGN §3.6, ARCHITECTURE §13.1, §15.3).
 *
 * - Левая панель: фильтры (в адресе `?point=&priority=&state=`), список в порядке сервера, пустое состояние,
 *   «Новая заявка».
 * - Правая панель: без выбора — сводка очереди; с выбором — заявка и действия.
 * - Выбор строки = адрес `/requests/:id` (переживает перезагрузку вместе с фильтрами).
 * - Карта: по умолчанию сцена очереди (features/map/scene.tsx) — А и Б и подсветка концов выбранной заявки,
 *   счётчики у маркеров из того же ответа `GET /requests`, клик по маркеру — фильтр по точке;
 *   ручная смена А или Б уводит в свободный расчёт (EndpointsBar).
 */
import { Inbox, Plus, Siren } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { isApiError } from '@/api/client'
import { useClock, useReference, useRequestQueue, type QueueFilters, type RequestRow } from '@/api/queries'
import { PlanningTabs, Slot } from '@/app/shell'
import { queueFiltersFromSearch, queueFiltersToSearch } from '@/app/url'
import { IncidentPanel } from '@/features/incidents/IncidentPanel'
import { IncidentStrip } from '@/features/incidents/IncidentStrip'
import { plural } from '@/shared/lib/format'
import { Banner, Button, EmptyState, PanelBody, PanelFooter, PanelHeader, Skeleton, toast } from '@/shared/ui'
import { hasActiveFilters, parseRequestId } from './display'
import { QueueFiltersBar } from './QueueFilters'
import { QueueSummaryPanel } from './QueueSummary'
import { RequestDetails } from './RequestDetails'
import { RequestFormSheet, type RequestEditor } from './RequestFormSheet'
import { RequestList } from './RequestList'

/** Открыт чат происшествия: `new` — новое сообщение, число — номер происшествия. */
export type IncidentView = 'new' | number | 'invalid'

/** `/incidents/new` и `/incidents/:id` — один компонент: после первого сообщения адрес меняется без перемонтирования. */
export function IncidentRoute() {
  const { id } = useParams()
  const n = Number(id)
  return <QueueRoute incident={id === 'new' ? 'new' : Number.isInteger(n) && n > 0 ? n : 'invalid'} />
}

export function QueueRoute({ incident }: { incident?: IncidentView } = {}) {
  const params = useParams()
  const requestId = incident === undefined ? parseRequestId(params.id) : null
  const hasIdParam = incident === undefined && params.id !== undefined
  const [search] = useSearchParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const filters = useMemo(() => queueFiltersFromSearch(search), [search])
  const reference = useReference()
  const clock = useClock()
  const queue = useRequestQueue(filters)
  const [editor, setEditor] = useState<RequestEditor | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const points = reference.data?.points
  const clockAt = queue.data?.clock.now_at ?? clock.data?.now_at
  const searchText = search.toString()

  const setFilters = (next: QueueFilters) =>
    navigate({ pathname, search: queueFiltersToSearch(next, search).toString() }, { replace: true })
  const select = (id: number) => navigate({ pathname: `/requests/${id}`, search: searchText })
  const toQueue = () => navigate({ pathname: '/requests', search: searchText })
  const openIncident = (id: number | 'new') => navigate({ pathname: `/incidents/${id}`, search: searchText })

  // После перезагрузки страницы выбранная строка видна в списке.
  const items = queue.data?.items
  useEffect(() => {
    if (!requestId || !items) return
    listRef.current?.querySelector(`[data-request-id="${requestId}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [requestId, items])

  function onSaved(row: RequestRow, kind: RequestEditor['kind']) {
    setEditor(null)
    if (kind === 'create') {
      toast({ title: `Заявка № ${row.id} создана`, tone: 'ok' })
      navigate({ pathname: `/requests/${row.id}`, search: searchText })
    } else {
      toast({ title: `Заявка № ${row.id} сохранена`, tone: 'ok' })
    }
  }

  const active = hasActiveFilters(filters)
  const shown = queue.data?.items.length ?? 0

  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">
          {incident === 'new'
            ? 'Сообщение о происшествии'
            : typeof incident === 'number'
              ? `Происшествие № ${incident}`
              : hasIdParam
                ? `Заявка № ${params.id}`
                : 'Очередь заявок'}
        </span>
      </Slot>

      <Slot name="left">
        <PanelBody>
          <PlanningTabs active="queue" />
          <PanelHeader
            title="Очередь"
            aside={
              queue.data ? (
                <span className="rounded-pill bg-track px-2 py-[3px] text-[12px] leading-4 font-semibold text-ink-2 tabular-nums">
                  {shown}
                </span>
              ) : null
            }
          />
          <QueueFiltersBar filters={filters} points={points ?? []} onChange={setFilters} />
          <IncidentStrip points={points} selectedId={typeof incident === 'number' ? incident : null} onSelect={openIncident} />
          <p aria-live="polite" className="sr-only">
            {queue.data ? `Показано ${shown} ${plural(shown, ['заявка', 'заявки', 'заявок'])}` : ''}
          </p>
          <div ref={listRef} className="grid gap-2">
            {queue.isPending ? (
              <div className="grid gap-2" aria-busy>
                <Skeleton className="h-[112px] w-full rounded-card" />
                <Skeleton className="h-[112px] w-full rounded-card" />
                <Skeleton className="h-[112px] w-full rounded-card" />
              </div>
            ) : queue.isError ? (
              <QueueError error={queue.error} onRetry={() => void queue.refetch()} onReset={() => setFilters({ pointId: null, states: [], priorities: [] })} retrying={queue.isFetching} />
            ) : shown === 0 ? (
              <EmptyState
                icon={<Inbox aria-hidden className="size-5" />}
                title={active ? 'Заявок по этим условиям нет' : 'Открытых заявок нет'}
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {active ? <Button onClick={() => setFilters({ pointId: null, states: [], priorities: [] })}>Сбросить фильтры</Button> : null}
                    <Button icon={<Plus aria-hidden className="size-4" />} onClick={() => setEditor({ kind: 'create' })}>
                      Новая заявка
                    </Button>
                  </div>
                }
              />
            ) : (
              <RequestList items={queue.data.items} points={points} clockAt={clockAt} selectedId={requestId} onSelect={select} />
            )}
          </div>
        </PanelBody>
        <PanelFooter>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" icon={<Plus aria-hidden className="size-4" />} onClick={() => setEditor({ kind: 'create' })}>
              Новая заявка
            </Button>
            <Button variant="secondary" icon={<Siren aria-hidden className="size-4" />} onClick={() => openIncident('new')}>
              Происшествие
            </Button>
          </div>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        {incident === 'new' || typeof incident === 'number' ? (
          <IncidentPanel incidentId={incident === 'new' ? null : incident} points={points} onClose={toQueue} />
        ) : incident === 'invalid' ? (
          <PanelBody>
            <PanelHeader title="Происшествие не найдено" />
            <EmptyState icon={<Siren aria-hidden className="size-5" />} title="Номер происшествия не распознан" action={<Button onClick={toQueue}>К очереди</Button>} />
          </PanelBody>
        ) : requestId ? (
          <RequestDetails
            requestId={requestId}
            points={points}
            clockAt={clockAt}
            onEdit={(request) => setEditor({ kind: 'edit', request })}
            onClose={toQueue}
          />
        ) : hasIdParam ? (
          <PanelBody>
            <PanelHeader title="Заявка не найдена" />
            <EmptyState icon={<Inbox aria-hidden className="size-5" />} title={`Номер заявки «${params.id}» не распознан`} action={<Button onClick={toQueue}>К очереди</Button>} />
          </PanelBody>
        ) : (
          <QueueSummaryPanel points={points} />
        )}
      </Slot>

      <RequestFormSheet
        editor={editor}
        onClose={() => setEditor(null)}
        onSaved={onSaved}
        reference={reference.data}
        clock={clock.data}
        clockPending={clock.isPending}
      />
    </>
  )
}

function QueueError({ error, onRetry, onReset, retrying }: { error: unknown; onRetry: () => void; onReset: () => void; retrying: boolean }) {
  if (isApiError(error) && error.code === 'validation_error') {
    return (
      <Banner tone="fail" role="alert" action={<Button onClick={onReset}>Сбросить фильтры</Button>}>
        {error.fields[0]?.message ?? error.message}
      </Banner>
    )
  }
  return (
    <Banner
      tone="fail"
      role="alert"
      action={
        <Button onClick={onRetry} loading={retrying}>
          Повторить
        </Button>
      }
    >
      {isApiError(error) ? error.message : 'Не удалось загрузить очередь'}
    </Banner>
  )
}
