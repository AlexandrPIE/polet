/** Режим «Мониторинг» (`/orders/:id/monitor`, `/plans/:id/monitor`) — ЗАГЛУШКА этапа 0. Заменяет T3A. */
import { Activity, ScrollText } from 'lucide-react'
import { useMatch } from 'react-router'
import { Slot } from '@/app/shell'
import { EmptyState, PanelBody, PanelHeader, SectionTitle, SimulationTag } from '@/shared/ui'

export function MonitoringRoute() {
  const plan = useMatch('/plans/:id/monitor')
  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">{plan ? `Мониторинг · план № ${plan.params.id}` : 'Мониторинг рейса'}</span>
        <SimulationTag />
      </Slot>
      <Slot name="left">
        <PanelBody>
          <PanelHeader title="Рейс" aside={<SimulationTag />} />
          <EmptyState icon={<Activity aria-hidden className="size-5" />} title="Симуляция не запущена">
            Здесь будут этапы рейса, модельное время и управление симуляцией.
          </EmptyState>
        </PanelBody>
      </Slot>
      <Slot name="right">
        <PanelBody>
          <PanelHeader title="Связь" />
          <SectionTitle>Журнал событий</SectionTitle>
          <EmptyState icon={<ScrollText aria-hidden className="size-5" />} title="Событий пока нет" />
        </PanelBody>
      </Slot>
    </>
  )
}
