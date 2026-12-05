/** Подтверждённый план (`/plans/:id`) — ЗАГЛУШКА этапа 0. Заменяет T3E. */
import { ClipboardList } from 'lucide-react'
import { useNavigate, useParams } from 'react-router'
import { Slot } from '@/app/shell'
import { Button, EmptyState, PanelBody, PanelFooter, PanelHeader } from '@/shared/ui'

export function PlanRoute() {
  const { id } = useParams()
  const navigate = useNavigate()
  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">План № {id}</span>
      </Slot>

      <Slot name="left">
        <PanelBody>
          <PanelHeader eyebrow="План рейса" title={`План № ${id}`} />
          <EmptyState icon={<ClipboardList aria-hidden className="size-5" />} title="Подтверждённый план">
            Здесь будут состав рейса, состояния заявок и итоги варианта.
          </EmptyState>
        </PanelBody>
        <PanelFooter>
          <Button variant="secondary" onClick={() => navigate(`/plans/${id}/monitor`)}>
            Мониторинг рейса
          </Button>
        </PanelFooter>
      </Slot>
    </>
  )
}
