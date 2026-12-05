/**
 * Планирование, вкладка «Заявки» (`/`, `/requests/:id`) — ЗАГЛУШКА этапа 0. Заменяет T2C.
 * Фильтры очереди — в параметрах URL `?point=&priority=&state=` (ARCHITECTURE §13.1).
 */
import { Inbox, ListChecks, Plus } from 'lucide-react'
import { useNavigate, useParams } from 'react-router'
import { PlanningTabs, Slot } from '@/app/shell'
import { Button, EmptyState, PanelBody, PanelFooter, PanelHeader, ProvenanceTag } from '@/shared/ui'

export function QueueRoute() {
  const { id } = useParams()
  const navigate = useNavigate()
  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">{id ? `Заявка № ${id}` : 'Очередь заявок'}</span>
      </Slot>

      <Slot name="left">
        <PanelBody>
          <PlanningTabs active="queue" />
          <PanelHeader eyebrow="Планирование доставки" title="Заявки" />
          <EmptyState icon={<Inbox aria-hidden className="size-5" />} title="Очередь заявок">
            Здесь будут фильтры и список заявок в порядке сервера.
          </EmptyState>
        </PanelBody>
        <PanelFooter>
          <Button variant="secondary" icon={<Plus aria-hidden className="size-4" />} disabled>
            Новая заявка
          </Button>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        <PanelBody>
          {id ? (
            <>
              <PanelHeader title={`Заявка № ${id}`} aside={<ProvenanceTag kind="synthetic" />} />
              <EmptyState icon={<ListChecks aria-hidden className="size-5" />} title="Карточка заявки">
                Здесь будут приоритет, состояние, груз, сроки и действия с заявкой.
              </EmptyState>
            </>
          ) : (
            <>
              <PanelHeader title="Сводка очереди" />
              <EmptyState icon={<ListChecks aria-hidden className="size-5" />} title="Выберите заявку в списке или на карте" />
            </>
          )}
        </PanelBody>
        {id ? (
          <PanelFooter>
            <Button variant="primary" size="l" block onClick={() => navigate(`/requests/${id}/plan`)}>
              Спланировать рейс
            </Button>
          </PanelFooter>
        ) : null}
      </Slot>
    </>
  )
}
