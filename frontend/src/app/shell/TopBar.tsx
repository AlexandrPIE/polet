import { Maximize2, PanelsTopLeft } from 'lucide-react'
import { Link } from 'react-router'
import { anyPanelPinned, panelsActions, usePanels } from '@/features/workspace/panels'
import { cn } from '@/shared/lib/cn'
import { GlassPanel, IconButton } from '@/shared/ui'
import { useSlotRef } from './slots'

/**
 * Шапка (DESIGN §2, версия 3): во всю ширину, прижата к верхнему краю экрана.
 * Слева — логотип: надпись «PILOT» белым, капсом (решение владельца); месторождение; по центру — слот (что открыто и состояние сохранения);
 * справа — «Скрыть панели» / «Показать панели» (обе боковые панели сразу). Демо-режим и часы сценария — в футере.
 */
export function TopBar({ compact }: { compact: boolean }) {
  const centerRef = useSlotRef('topbarCenter')
  const shown = usePanels(anyPanelPinned)
  return (
    <GlassPanel
      as="header"
      radius="none"
      className="absolute inset-x-0 top-0 z-30 flex h-12 items-center gap-4 border-x-0 border-t-0 pr-2 pl-4"
    >
      <Link to="/" aria-label="Pilot — на главную" className="flex shrink-0 items-center rounded-field focus-ring">
        <span aria-hidden className="text-[17px] leading-5 font-bold tracking-[0.12em] text-white uppercase select-none">
          Pilot
        </span>
      </Link>
      <div className={cn('shrink-0 border-l border-sep pl-4 text-[13px] leading-[18px] text-ink-3', compact && 'hidden')}>
        Чаяндинское НГКМ, Якутия
      </div>
      <div ref={centerRef} className="mx-auto flex min-w-0 items-center gap-2.5 text-[14px] leading-5 font-semibold text-ink" />
      <IconButton label={shown ? 'Скрыть панели' : 'Показать панели'} onClick={panelsActions.toggleAll}>
        {shown ? <Maximize2 aria-hidden className="size-4" /> : <PanelsTopLeft aria-hidden className="size-4" />}
      </IconButton>
    </GlassPanel>
  )
}
