/** План рейса (`/requests/:id/plan`) — ЗАГЛУШКА этапа 0. Заменяет T3E. */
import { Route as RouteIcon, Scale } from 'lucide-react'
import { useNavigate, useParams } from 'react-router'
import { Slot } from '@/app/shell'
import { Button, EmptyState, PanelBody, PanelFooter, PanelHeader, ProvenanceTag, TextButton } from '@/shared/ui'

export function PlanPreviewRoute() {
  const { id } = useParams()
  const navigate = useNavigate()
  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">План рейса · заявка № {id}</span>
        <span className="type-secondary text-ink-2">Не подтверждён</span>
      </Slot>

      <Slot name="left">
        <PanelBody>
          <PanelHeader eyebrow={`Заявка № ${id}`} title="План рейса" />
          <EmptyState icon={<RouteIcon aria-hidden className="size-5" />} title="Состав рейса">
            Здесь будут груз туда и обратно, старт и аппарат.
          </EmptyState>
        </PanelBody>
        <PanelFooter>
          <Button variant="primary" size="l" block disabled>
            Рассчитать стоимость и доставку
          </Button>
          <TextButton onClick={() => navigate(`/requests/${id}`)}>К очереди</TextButton>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        <PanelBody>
          <PanelHeader title="Сравнение вариантов" aside={<ProvenanceTag kind="synthetic" note="Расчёт по модели, не допуск к полёту" />} />
          <EmptyState icon={<Scale aria-hidden className="size-5" />} title="Обратный груз">
            Здесь будут карточки транспорта, выбор обратного груза и сравнение двух вариантов.
          </EmptyState>
        </PanelBody>
        <PanelFooter>
          <Button variant="primary" size="l" block disabled>
            Подтвердить план
          </Button>
        </PanelFooter>
      </Slot>
    </>
  )
}
