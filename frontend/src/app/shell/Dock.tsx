import { ChartBar } from 'lucide-react'
import type { ComponentType } from 'react'
import { Link, matchPath, useLocation } from 'react-router'
import { useWorkspace } from '@/features/workspace/store'
import { cn } from '@/shared/lib/cn'
import {
  GlassPanel,
  NavAboutIcon,
  NavMonitorIcon,
  NavOrdersIcon,
  NavPlanIcon,
  NavScenariosIcon,
  Tooltip,
} from '@/shared/ui'

interface Item {
  key: string
  label: string
  /** Полное имя для диктора и подсказки. */
  title: string
  to: string | null
  Icon: ComponentType<{ size?: number }>
  active: boolean
  disabledReason?: string
}

const itemClass =
  'relative grid w-16 justify-items-center gap-1 whitespace-nowrap pt-2.5 pb-2 text-[10.5px] leading-3 font-medium text-ink-3 focus-ring ' +
  'transition-[background,color,box-shadow] duration-(--dur-fast) ease-glass hover:bg-hover hover:text-ink'
// Активный пункт получает aria-current="page" и оформляется по нему: подложка холодного графита и синяя
// черта у левого края. className-функцию NavLink не используем: Radix Slot (Tooltip asChild) склеивает
// className как строки. Активность считаем сами — один режим занимает несколько адресов (ARCHITECTURE §13.1).
const activeClass =
  'aria-[current=page]:bg-raised aria-[current=page]:text-blue aria-[current=page]:shadow-[inset_2px_0_0_var(--blue)] ' +
  'aria-[current=page]:hover:bg-raised aria-[current=page]:hover:text-blue'
const disabledClass = 'cursor-not-allowed text-ink-4 opacity-70 hover:bg-transparent hover:text-ink-4'

function DockItem({ item }: { item: Item }) {
  const content = (
    <>
      <item.Icon size={20} />
      <span>{item.label}</span>
    </>
  )
  if (!item.to) {
    return (
      <Tooltip content={item.disabledReason} side="right">
        <button type="button" aria-disabled="true" aria-label={`${item.title} — недоступно`} className={cn(itemClass, disabledClass)}>
          {content}
        </button>
      </Tooltip>
    )
  }
  return (
    <Tooltip content={item.title !== item.label ? item.title : undefined} side="right">
      <Link
        to={item.to}
        aria-current={item.active ? 'page' : undefined}
        aria-label={item.title !== item.label ? item.title : undefined}
        className={cn(itemClass, activeClass)}
      >
        {content}
      </Link>
    </Tooltip>
  )
}

const NO_ORDER = 'Сначала сохраните расчёт: сценарии строятся по сохранённому расчёту'
const NO_FLIGHT = 'Мониторинг открывается для сохранённого расчёта или подтверждённого плана'

/** Адреса режима «Планирование»: обе вкладки, план рейса и подтверждённый план. */
const PLANNING_PATHS = ['/', '/requests/:id', '/requests/:id/plan', '/calc', '/orders/:id', '/plans/:id']

/**
 * Навигация по режимам (DESIGN §2): Планирование · Журнал · Аналитика · Сценарии · Мониторинг; внизу колонки — О проекте.
 * «Сценарии» недоступны без сохранённого расчёта, «Мониторинг» — без расчёта или подтверждённого плана.
 * Id расчёта — из адреса, иначе последний сохранённый/открытый в рабочем пространстве (`useWorkspace().orderId`);
 * id подтверждённого плана — из адреса.
 */
export function Dock({ compact }: { compact: boolean }) {
  const { pathname } = useLocation()
  const at = (pattern: string, end = true) => matchPath({ path: pattern, end }, pathname)
  const storedOrderId = useWorkspace((s) => s.orderId)
  const orderId = at('/orders/:id', false)?.params.id ?? storedOrderId ?? undefined
  const planId = at('/plans/:id', false)?.params.id

  const items: Item[] = [
    {
      key: 'plan',
      label: 'План',
      title: 'Планирование',
      to: orderId ? `/orders/${orderId}` : planId ? `/plans/${planId}` : '/',
      Icon: NavPlanIcon,
      active: PLANNING_PATHS.some((p) => at(p)),
    },
    { key: 'journal', label: 'Журнал', title: 'Журнал', to: '/journal', Icon: NavOrdersIcon, active: !!at('/journal') },
    {
      key: 'analytics',
      label: 'Аналитика',
      title: 'Аналитика полётов',
      to: '/analytics',
      Icon: ChartBar,
      active: !!(at('/analytics') || at('/analytics/flights/:id')),
    },
    {
      key: 'compare',
      label: 'Сценарии',
      title: 'Сценарии',
      to: orderId ? `/orders/${orderId}/compare` : null,
      Icon: NavScenariosIcon,
      active: !!at('/orders/:id/compare'),
      disabledReason: NO_ORDER,
    },
    {
      key: 'monitor',
      label: 'Монитор',
      title: 'Мониторинг',
      to: orderId ? `/orders/${orderId}/monitor` : planId ? `/plans/${planId}/monitor` : null,
      Icon: NavMonitorIcon,
      active: !!(at('/orders/:id/monitor') || at('/plans/:id/monitor')),
      disabledReason: NO_FLIGHT,
    },
  ]
  const about: Item = { key: 'about', label: 'О проекте', title: 'О проекте', to: '/about', Icon: NavAboutIcon, active: !!at('/about') }

  if (compact) {
    return (
      <GlassPanel
        as="nav"
        aria-label="Режимы"
        radius="none"
        density="strong"
        className="absolute inset-x-0 bottom-7 z-30 flex h-14 items-stretch justify-around border-x-0 border-b-0"
      >
        {[...items, about].map((i) => (
          <DockItem key={i.key} item={i} />
        ))}
      </GlassPanel>
    )
  }
  // Навигация — левый край сайдбара: от шапки до футера, вплотную к левой панели.
  return (
    <GlassPanel
      radius="none"
      density="strong"
      className="absolute top-12 bottom-7 left-0 z-30 flex w-16 flex-col border-y-0 border-l-0 py-1"
    >
      <nav aria-label="Режимы" className="flex flex-col">
        {items.map((i) => (
          <DockItem key={i.key} item={i} />
        ))}
      </nav>
      <nav aria-label="Справка" className="mt-auto flex flex-col border-t border-sep pt-1">
        <DockItem item={about} />
      </nav>
    </GlassPanel>
  )
}
