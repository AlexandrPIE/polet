import { PanelsTopLeft } from 'lucide-react'
import { Link } from 'react-router'
import { panelsActions } from '@/features/workspace/panels'
import { cn } from '@/shared/lib/cn'
import { DroneIcon, GlassPanel, IconButton } from '@/shared/ui'
import { useSlotRef } from './slots'

/**
 * Шапка (DESIGN §2, версия 3): во всю ширину, прижата к верхнему краю экрана.
 * Слева — знак и «Polet», месторождение; по центру — слот (что открыто и состояние сохранения);
 * справа — «Показать панели». Демо-режим и часы сценария — в футере.
 */
export function TopBar({ compact }: { compact: boolean }) {
  const centerRef = useSlotRef('topbarCenter')
  return (
    <GlassPanel
      as="header"
      radius="none"
      className="absolute inset-x-0 top-0 z-30 flex h-12 items-center gap-4 border-x-0 border-t-0 pr-2 pl-4"
    >
      <Link to="/" className="flex shrink-0 items-center gap-2.5 focus-ring" aria-label="Polet — на главную">
        <span
          aria-hidden
          className="grid size-7 place-items-center bg-linear-[160deg] from-(--brand-from) to-(--brand-to) text-white shadow-blue-glow"
        >
          <DroneIcon size={16} />
        </span>
        <span className="type-brand">Polet</span>
      </Link>
      <div className={cn('shrink-0 border-l border-sep pl-4 text-[13px] leading-[18px] text-ink-3', compact && 'hidden')}>
        Чаяндинское НГКМ, Якутия
      </div>
      <div ref={centerRef} className="mx-auto flex min-w-0 items-center gap-2.5 text-[14px] leading-5 font-semibold text-ink" />
      <IconButton label="Показать панели" onClick={panelsActions.showAll}>
        <PanelsTopLeft aria-hidden className="size-4" />
      </IconButton>
    </GlassPanel>
  )
}
