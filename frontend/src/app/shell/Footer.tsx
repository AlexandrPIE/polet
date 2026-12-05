import { TriangleExclamationPoint } from 'lucide-react'
import { Link } from 'react-router'
import { cn } from '@/shared/lib/cn'
import { ClockTime, GlassPanel } from '@/shared/ui'
import { useSlotRef } from './slots'

/**
 * Футер (DESIGN §2, версия 3): во всю ширину, прижат к нижнему краю экрана.
 * Слева — демо-режим (честность демо: данные модельные, точки условные; открывает «О проекте») и часы сценария,
 * справа — атрибуция источников карты (слот `mapAttribution`, убирать нельзя).
 *
 * `clockAt` — `Clock.now_at`: `undefined` — загружается (блок не показывается), `null` — «Нет данных».
 */
export function Footer({ compact, clockAt }: { compact: boolean; clockAt?: string | null }) {
  const attribution = useSlotRef('mapAttribution')
  return (
    <GlassPanel
      as="footer"
      radius="none"
      density="strong"
      className="absolute inset-x-0 bottom-0 z-30 flex h-7 items-center gap-5 border-x-0 border-b-0 px-4 text-[11px] leading-[14px]"
    >
      <Link
        to="/about"
        className="flex shrink-0 items-center gap-1.5 font-medium text-risk focus-ring hover:underline underline-offset-2"
      >
        <TriangleExclamationPoint aria-hidden className="size-3" />
        {compact ? 'Демо-режим' : 'Демо-режим: данные модельные, точки условные'}
      </Link>
      {clockAt !== undefined && !compact ? (
        <ClockTime at={clockAt} label="часы сценария" className="shrink-0 [&_*]:text-[11px] [&_*]:leading-[14px]" />
      ) : null}
      <div
        ref={attribution}
        className={cn('ml-auto flex min-w-0 justify-end truncate font-medium text-map-attribution', compact && 'max-w-[55%]')}
      />
    </GlassPanel>
  )
}
