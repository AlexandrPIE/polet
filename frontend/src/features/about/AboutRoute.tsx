/** «О проекте» (`/about`) — ЗАГЛУШКА этапа 0. Заменяет T2E. */
import { Info } from 'lucide-react'
import { Slot } from '@/app/shell'
import { EmptyState, GlassPanel, PanelBody, PanelHeader } from '@/shared/ui'

export function AboutRoute() {
  return (
    <>
      <Slot name="topbarCenter">
        <span>О проекте</span>
      </Slot>
      <Slot name="center">
        <GlassPanel as="section" aria-label="О проекте" density="strong" className="flex w-[720px] max-w-full flex-col">
          <PanelBody>
            <PanelHeader eyebrow="Демо-режим · модельные данные" title="О проекте" />
            <EmptyState icon={<Info aria-hidden className="size-5" />} title="Границы демонстрации">
              Точки условные, симуляция — не реальный полёт, проверка модели — не допуск к полёту.
            </EmptyState>
          </PanelBody>
        </GlassPanel>
      </Slot>
    </>
  )
}
