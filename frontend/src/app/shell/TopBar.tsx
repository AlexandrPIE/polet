import { PanelsTopLeft, TriangleExclamationPoint } from 'lucide-react'
import { Link } from 'react-router'
import { panelsActions } from '@/features/workspace/panels'
import { cn } from '@/shared/lib/cn'
import { Button, ClockTime, DroneIcon, GlassPanel } from '@/shared/ui'
import { useSlotRef } from './slots'

/**
 * Верхняя строка (DESIGN §2): знак и «Polet», месторождение, центр — слот, часы сценария,
 * «Показать панели», «Демо-режим».
 *
 * `clockAt` — `Clock.now_at` из `GET /clock` (ARCHITECTURE §15.2). `undefined` — часы ещё не подключены
 * (запрос появится в api/queries.ts), блок не показывается; `null` — «Нет данных».
 */
export function TopBar({ compact, clockAt }: { compact: boolean; clockAt?: string | null }) {
  const centerRef = useSlotRef('topbarCenter')
  return (
    <GlassPanel
      as="header"
      radius="bar"
      className="absolute top-3 right-3 left-3 z-30 flex h-[52px] items-center gap-3.5 pr-2.5 pl-3"
    >
      <Link to="/" className="flex shrink-0 items-center gap-2.5 rounded-field focus-ring" aria-label="Polet — на главную">
        <span
          aria-hidden
          className="grid size-[30px] place-items-center rounded-field bg-linear-[160deg] from-(--brand-from) to-(--brand-to) text-white shadow-blue-glow"
        >
          <DroneIcon size={18} />
        </span>
        <span className="type-brand">Polet</span>
      </Link>
      <div className={cn('shrink-0 border-l border-sep pl-3.5 text-[13px] leading-[18px] font-medium text-ink-2', compact && 'hidden')}>
        Чаяндинское НГКМ · Якутия
      </div>
      <div ref={centerRef} className="mx-auto flex min-w-0 items-center gap-2.5 text-[14px] leading-5 font-semibold text-ink" />
      {clockAt !== undefined && !compact ? <ClockTime at={clockAt} label="часы сценария" className="shrink-0" /> : null}
      <Button
        variant="secondary"
        icon={<PanelsTopLeft aria-hidden className="size-4" />}
        onClick={panelsActions.showAll}
        className={cn(compact && 'px-2.5')}
      >
        <span className={cn(compact && 'sr-only')}>Показать панели</span>
      </Button>
      <Link
        to="/about"
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-pill border border-risk-line bg-risk-bg px-3 text-[12px] leading-4 font-semibold text-risk focus-ring hover:border-risk"
      >
        <TriangleExclamationPoint aria-hidden className="size-3.5" />
        {compact ? 'Демо' : 'Демо-режим · модельные данные'}
      </Link>
    </GlassPanel>
  )
}
