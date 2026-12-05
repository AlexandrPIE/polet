/**
 * Режим «Сценарии» (`/orders/:id/compare`, DESIGN §3.3, ARCHITECTURE §9).
 *
 * Широкий лист из плотного стекла по центру (до 960 px), карта под ним затемнена оболочкой.
 * Два столбца — «Базовый» и «Осторожный», между ними разница итогов. Правка параметра в столбце
 * сохраняет и пересчитывает только этот сценарий. Различия входов и их счётчик — из `/scenarios/diff`.
 * Лист закрывается кнопкой и Escape и возвращает на `/orders/:id`.
 */
import { Columns2, X } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { useNavigate, useParams } from 'react-router'
import { isApiError } from '@/api/client'
import { useOrder, useReference, type OrderDetail } from '@/api/queries'
import { Slot } from '@/app/shell'
import { Banner, Button, EmptyState, GlassPanel, IconButton, PanelHeader, Skeleton, SkeletonText } from '@/shared/ui'
import { useCreateCautious, useScenarioDiff, type Scenario, type ScenarioDiff } from './api'
import { CompareTable } from './CompareTable'
import type { CellContext } from './fields'
import { toCalcInputs, type InputDifference } from './inputs'
import { useScenarioEditor, type ReferenceDrone } from './useScenarioEditor'

export function ScenariosRoute() {
  const { id = '' } = useParams()
  const order = useOrder(id)
  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">Сравнение сценариев</span>
        {order.data ? <span className="truncate type-secondary text-ink-2">{order.data.title}</span> : null}
      </Slot>
      <Slot name="center">
        <CompareSheet orderId={id} />
      </Slot>
    </>
  )
}

function CompareSheet({ orderId }: { orderId: string }) {
  const navigate = useNavigate()
  const order = useOrder(orderId)
  const sheetRef = useRef<HTMLElement>(null)
  const close = () => navigate(`/orders/${orderId}`)

  // Escape закрывает лист. Открытый список или подсказка Radix забирают Escape себе (defaultPrevented).
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    sheetRef.current?.focus({ preventScroll: true })
  }, [])

  const detail = order.data
  const base = detail?.scenarios.find((s) => s.kind === 'base') ?? null
  const cautious = detail?.scenarios.find((s) => s.kind === 'cautious') ?? null
  const ready = Boolean(base?.result && toCalcInputs(base.inputs))
  const diff = useScenarioDiff(orderId, ready ? base?.id : null, ready ? cautious?.id : null)

  return (
    <GlassPanel
      as="section"
      ref={sheetRef}
      tabIndex={-1}
      aria-labelledby="compare-title"
      density="strong"
      className="relative flex max-h-full w-[960px] max-w-full flex-col self-start overflow-hidden outline-none"
    >
      <div className="shrink-0 px-5 pt-4 pb-3">
        <PanelHeader
          titleId="compare-title"
          eyebrow={detail ? `Сценарии · ${detail.title}` : 'Сценарии'}
          title="Сравнение сценариев"
          aside={
            <>
              {ready && cautious ? <DiffCounter loading={diff.isPending} error={diff.isError} count={diff.data?.count} /> : null}
              <IconButton label="Закрыть сравнение" onClick={close}>
                <X aria-hidden className="size-5" />
              </IconButton>
            </>
          }
        />
      </div>

      {order.isPending ? (
        <div className="grid gap-3 px-5 pb-5" aria-busy>
          <Skeleton className="h-10" />
          <SkeletonText lines={6} />
        </div>
      ) : order.isError ? (
        <div className="px-5 pb-5">
          {isApiError(order.error) && order.error.code === 'not_found' ? (
            <EmptyState
              icon={<Columns2 aria-hidden className="size-5" />}
              title="Расчёт не найден"
              action={<Button onClick={() => navigate('/journal')}>Открыть журнал</Button>}
            >
              Возможно, он удалён. Сохранённые расчёты — в журнале.
            </EmptyState>
          ) : (
            <Banner
              tone="fail"
              role="alert"
              title="Не удалось загрузить расчёт."
              action={
                <Button size="m" onClick={() => void order.refetch()}>
                  Повторить
                </Button>
              }
            >
              {order.error.message}
            </Banner>
          )}
        </div>
      ) : !ready || !base || !detail ? (
        <div className="px-5 pb-5">
          <EmptyState
            icon={<Columns2 aria-hidden className="size-5" />}
            title="Расчёт ещё не рассчитан"
            action={
              <Button variant="primary" onClick={close}>
                Перейти к расчёту
              </Button>
            }
          >
            Сценарии сравниваются по рассчитанному расчёту. Заполните его и нажмите «Рассчитать стоимость и доставку».
          </EmptyState>
        </div>
      ) : (
        <CompareBody
          orderId={orderId}
          detail={detail}
          base={base}
          cautious={cautious}
          differences={diff.data?.differences}
          resultsDiff={diff.data?.results}
          diffFetching={diff.isFetching}
        />
      )}
    </GlassPanel>
  )
}

function DiffCounter({ loading, error, count }: { loading: boolean; error: boolean; count: number | undefined }) {
  return (
    <p className="type-secondary text-ink-2" role="status">
      Различий во входных данных:{' '}
      <b className="font-semibold text-ink tabular-nums">{loading ? '…' : error || count === undefined ? 'Нет данных' : count}</b>
    </p>
  )
}

function CompareBody({
  orderId,
  detail,
  base,
  cautious,
  differences,
  resultsDiff,
  diffFetching,
}: {
  orderId: string
  detail: OrderDetail
  base: Scenario
  cautious: Scenario | null
  differences: readonly InputDifference[] | undefined
  resultsDiff: ScenarioDiff['results'] | undefined
  diffFetching: boolean
}) {
  const reference = useReference()
  const presets = useMemo(() => reference.data?.weather_presets ?? [], [reference.data])

  const droneOf = (scenario: Scenario | null): ReferenceDrone | null => {
    const droneId = scenario?.inputs.drone_id
    const v = reference.data?.vehicles.find((x) => x.id === droneId && x.mode === 'drone')
    return v ? { speed_kmh: v.speed_kmh, tariffs: v.tariffs } : null
  }

  const baseEditor = useScenarioEditor({ orderId, scenario: base, referenceDrone: droneOf(base), presets })
  const cautiousEditor = useScenarioEditor({ orderId, scenario: cautious, referenceDrone: droneOf(cautious), presets })

  const disabled = !reference.data
  const baseCtx: CellContext = { editor: baseEditor, side: 'a', columnName: base.name || 'Базовый', differences, disabled }
  const cautiousCtx: CellContext | null = cautious
    ? { editor: cautiousEditor, side: 'b', columnName: cautious.name || 'Осторожный', differences, disabled }
    : null

  return (
    <>
      {!base.result_matches_inputs ? (
        <div className="shrink-0 px-5 pb-3">
          <Banner tone="risk">
            Итоги базового сценария рассчитаны для прежних входов: расчёт изменён после последнего пересчёта. Любая правка здесь
            пересчитает базовый сценарий с его текущими входами.
          </Banner>
        </div>
      ) : null}
      <CompareTable
        base={baseCtx}
        cautious={cautiousCtx}
        resultsDiff={resultsDiff}
        diffFetching={diffFetching}
        cautiousPlaceholder={<CreateCautious orderId={orderId} baseMatches={base.result_matches_inputs} title={detail.title} />}
      />
    </>
  )
}

function CreateCautious({ orderId, baseMatches, title }: { orderId: string; baseMatches: boolean; title: string }) {
  const navigate = useNavigate()
  const create = useCreateCautious(orderId)
  const error = create.error
  return (
    <div className="grid gap-3">
      <EmptyState
        icon={<Columns2 aria-hidden className="size-5" />}
        title="Осторожного сценария пока нет"
        action={
          <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
            Создать осторожный сценарий
          </Button>
        }
      >
        Копия входов базового сценария «{title}» с погодой «Осторожная». Дальше сценарии меняются независимо.
      </EmptyState>
      {error ? (
        <Banner
          tone="fail"
          role="alert"
          title="Сценарий не создан."
          action={
            isApiError(error) && error.code === 'conflict' ? (
              <Button size="m" onClick={() => navigate(`/orders/${orderId}`)}>
                Вернуться к расчёту
              </Button>
            ) : (
              <Button size="m" onClick={() => create.mutate()}>
                Повторить
              </Button>
            )
          }
        >
          {error.message}
          {isApiError(error) && error.code === 'conflict' && !baseMatches ? ' Пересчитайте расчёт с текущими входами.' : null}
        </Banner>
      ) : null}
    </div>
  )
}
