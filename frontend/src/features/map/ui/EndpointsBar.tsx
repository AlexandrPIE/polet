/**
 * Блок А/Б (DESIGN §4.2, §3.6): два поля в одной стеклянной капсуле — «Пункт отправления» и
 * «Пункт назначения» с выбором из списка точек. Это и текстовая альтернатива карте (DESIGN §8).
 *
 * Смена пункта:
 *  - на вкладке «Расчёт» — меняет черновик;
 *  - при выбранной заявке (очередь, план рейса) — уводит в свободный расчёт (`/calc`) с этими точками
 *    и грузом заявки в черновике; привязка к заявке снимается, под блоком на 4 с —
 *    «Заявка № 101 снята. Свободный расчёт» (ARCHITECTURE §13.1);
 *  - без выбранной заявки на вкладке «Заявки» — тоже переход в свободный расчёт.
 */
import { Check, ChevronDown } from 'lucide-react'
import { Select as RSelect } from 'radix-ui'
import { useNavigate } from 'react-router'
import type { Point } from '@/api/queries'
import { useWorkspace, type OrderDraft } from '@/features/workspace/store'
import { cn } from '@/shared/lib/cn'
import { GlassPanel } from '@/shared/ui'
import { showMapNotice } from '../runtime'
import type { ResolvedScene } from '../scene'

type Which = 'origin' | 'destination'

const TITLE: Record<Which, string> = { origin: 'Пункт отправления', destination: 'Пункт назначения' }
const NOT_SELECTED = 'Не выбран'

function Indicator({ which }: { which: Which }) {
  return (
    <span
      aria-hidden
      className={cn(
        'row-span-2 size-2.5 shrink-0 rounded-full',
        which === 'origin' ? 'bg-blue' : 'bg-white shadow-[0_0_0_2.5px_var(--blue)]',
      )}
    />
  )
}

function pointHint(p: Point): string {
  return p.role === 'base' ? 'База · транспорт базируется здесь' : `рядом с: ${p.anchor.description}`
}

function EndpointSelect({
  which,
  value,
  points,
  onChange,
  readonly,
}: {
  which: Which
  value: string | null
  points: Point[]
  onChange: (id: string) => void
  readonly: boolean
}) {
  const point = points.find((p) => p.id === value)
  const name = point?.name ?? NOT_SELECTED
  const cell = 'grid min-w-0 grid-cols-[auto_1fr_auto] items-center gap-x-2.5 px-3.5 py-[9px] text-left'
  if (readonly) {
    return (
      <div className={cell} role="group" aria-label={`${TITLE[which]}: ${name}`}>
        <Indicator which={which} />
        <span className="type-label col-start-2">{TITLE[which]}</span>
        <b className="col-start-2 truncate text-[14px] leading-5 font-semibold text-ink">{name}</b>
      </div>
    )
  }
  return (
    <RSelect.Root value={value ?? undefined} onValueChange={onChange}>
      <RSelect.Trigger
        aria-label={`${TITLE[which]}: ${name}. Изменить`}
        className={cn(
          cell,
          'group w-full rounded-[inherit] outline-none focus-ring transition-[background] duration-(--dur-fast) ease-glass hover:bg-hover',
          'data-[state=open]:bg-hover',
        )}
      >
        <Indicator which={which} />
        <span className="type-label col-start-2">{TITLE[which]}</span>
        <b className={cn('col-start-2 truncate text-[14px] leading-5 font-semibold', point ? 'text-ink' : 'text-ink-3')}>
          <RSelect.Value placeholder={NOT_SELECTED}>{name}</RSelect.Value>
        </b>
        <RSelect.Icon asChild>
          <ChevronDown
            aria-hidden
            className="col-start-3 row-span-2 row-start-1 size-4 text-ink-3 transition-transform duration-(--dur-fast) group-data-[state=open]:rotate-180"
          />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content
          position="popper"
          sideOffset={6}
          collisionPadding={12}
          data-density="strong"
          className="glass z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-card data-[state=open]:animate-[polet-fade-in_var(--dur-fast)_var(--ease)]"
        >
          <RSelect.Viewport className="p-1">
            {points.map((p) => (
              <RSelect.Item
                key={p.id}
                value={p.id}
                className="relative grid cursor-default grid-cols-[1fr_auto] items-center gap-x-3 rounded-field py-2 pr-2 pl-3 text-[15px] leading-5 text-ink outline-none select-none data-[highlighted]:bg-blue-soft data-[state=checked]:font-semibold"
              >
                <span className="min-w-0">
                  <RSelect.ItemText>{p.name}</RSelect.ItemText>
                  <span className="block type-hint font-normal">{pointHint(p)}</span>
                </span>
                <RSelect.ItemIndicator>
                  <Check aria-hidden className="size-4 text-blue" />
                </RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  )
}

export function EndpointsBar({ scene, points }: { scene: ResolvedScene; points: Point[] }) {
  const navigate = useNavigate()
  const setDraft = useWorkspace((s) => s.setDraft)
  if (scene.endpointsControl === 'hidden') return null
  const readonly = scene.endpointsControl === 'readonly'
  const origin = scene.endpoints?.originId ?? null
  const destination = scene.endpoints?.destinationId ?? null

  function change(which: Which, id: string) {
    const next = { originId: origin, destinationId: destination, [which === 'origin' ? 'originId' : 'destinationId']: id }
    if (scene.view.kind === 'calc') {
      setDraft(which === 'origin' ? { origin_id: id } : { destination_id: id })
      return
    }
    // Очередь или план рейса: ручная смена А или Б — свободный расчёт с этими точками.
    const patch: Partial<OrderDraft> = {}
    if (next.originId) patch.origin_id = next.originId
    if (next.destinationId) patch.destination_id = next.destinationId
    const r = scene.boundRequest
    if (r) {
      const prev = useWorkspace.getState().draft.forward ?? {}
      patch.forward = { ...prev, name: r.cargo.name, units: r.cargo.units, weight_kg: r.cargo.weight_kg, divisible: r.cargo.divisible }
      patch.downtime_applies = r.causes_downtime
      patch.downtime_rate_rub_per_min = r.downtime_rate_rub_per_min
    }
    setDraft(patch)
    navigate('/calc')
    if (r) showMapNotice(`Заявка № ${r.id} снята. Свободный расчёт`)
  }

  return (
    <GlassPanel
      as="section"
      aria-label="Пункты маршрута"
      density="regular"
      radius="capsule"
      className="grid w-[500px] max-w-full grid-cols-2 divide-x divide-sep"
    >
      <EndpointSelect which="origin" value={origin} points={points} onChange={(id) => change('origin', id)} readonly={readonly} />
      <EndpointSelect
        which="destination"
        value={destination}
        points={points}
        onChange={(id) => change('destination', id)}
        readonly={readonly}
      />
    </GlassPanel>
  )
}
