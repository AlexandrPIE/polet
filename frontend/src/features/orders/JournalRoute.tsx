/** Режим «Журнал» (`/journal`): планы и расчёты — ЗАГЛУШКА этапа 0. Заменяет T2E. */
import { Plus, ScrollText } from 'lucide-react'
import { useNavigate } from 'react-router'
import { Slot } from '@/app/shell'
import { Button, EmptyState, PanelBody, PanelFooter, PanelHeader, SectionTitle, Separator } from '@/shared/ui'

export function JournalRoute() {
  const navigate = useNavigate()
  return (
    <>
      <Slot name="topbarCenter">
        <span>Журнал</span>
      </Slot>
      <Slot name="left">
        <PanelBody>
          <PanelHeader eyebrow="Журнал" title="Планы и расчёты" />
          <SectionTitle>Планы рейсов</SectionTitle>
          <EmptyState icon={<ScrollText aria-hidden className="size-5" />} title="Подтверждённых планов пока нет">
            План появится здесь после подтверждения в очереди заявок.
          </EmptyState>
          <Separator />
          <SectionTitle>Расчёты</SectionTitle>
          <EmptyState icon={<ScrollText aria-hidden className="size-5" />} title="Сохранённых расчётов пока нет" />
        </PanelBody>
        <PanelFooter>
          <Button variant="secondary" icon={<Plus aria-hidden className="size-4" />} onClick={() => navigate('/calc')}>
            Новый расчёт
          </Button>
        </PanelFooter>
      </Slot>
    </>
  )
}
