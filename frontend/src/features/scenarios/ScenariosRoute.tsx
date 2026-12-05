/** Режим «Сценарии» (`/orders/:id/compare`) — ЗАГЛУШКА этапа 0. Заменяет T3B. */
import { Columns2 } from 'lucide-react'
import { Slot } from '@/app/shell'
import { EmptyState, GlassPanel, PanelBody, PanelHeader } from '@/shared/ui'

export function ScenariosRoute() {
  return (
    <>
      <Slot name="topbarCenter">
        <span>Сравнение сценариев</span>
      </Slot>
      <Slot name="center">
        <GlassPanel as="section" aria-label="Сравнение сценариев" density="strong" className="flex w-[960px] max-w-full flex-col">
          <PanelBody>
            <PanelHeader eyebrow="Сценарии" title="Базовый и осторожный" />
            <EmptyState icon={<Columns2 aria-hidden className="size-5" />} title="Сравнение сценариев">
              Здесь будут два столбца параметров и итогов и разница между ними.
            </EmptyState>
          </PanelBody>
        </GlassPanel>
      </Slot>
    </>
  )
}
