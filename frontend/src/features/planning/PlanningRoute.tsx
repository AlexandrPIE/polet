/**
 * Планирование, вкладка «Расчёт» (`/calc`, `/orders/:id`) — ЗАГЛУШКА этапа 0.
 * Заменяет T2A (форма, результаты, нижний лист).
 */
import { ClipboardList, Scale } from 'lucide-react'
import { useState } from 'react'
import { useParams } from 'react-router'
import { PlanningTabs, Slot } from '@/app/shell'
import {
  BottomSheet,
  Button,
  EmptyState,
  PanelBody,
  PanelFooter,
  PanelHeader,
  ProvenanceTag,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextButton,
} from '@/shared/ui'

const TABS = [
  { value: 'compare', label: 'Сравнение' },
  { value: 'schedule', label: 'Расписание' },
  { value: 'risks', label: 'Риски' },
  { value: 'assumptions', label: 'Допущения' },
] as const

export function PlanningRoute() {
  const { id } = useParams()
  const [sheetOpen, setSheetOpen] = useState(false)
  const [tab, setTab] = useState<string>('compare')
  return (
    <>
      <Slot name="topbarCenter">
        <span className="truncate">{id ? 'Расчёт' : 'Новый расчёт'}</span>
        <span className="type-secondary text-ink-2">{id ? 'Сохранена' : 'Не сохранена'}</span>
      </Slot>

      <Slot name="left">
        <PanelBody>
          <PlanningTabs active="calc" />
          <PanelHeader eyebrow="Планирование доставки" title={id ? 'Расчёт' : 'Новый расчёт'} />
          <EmptyState icon={<ClipboardList aria-hidden className="size-5" />} title="Форма расчёта">
            Здесь будут груз, обратная загрузка, срок и выбор дрона.
          </EmptyState>
        </PanelBody>
        <PanelFooter>
          <Button variant="primary" size="l" block disabled>
            Рассчитать стоимость и доставку
          </Button>
          <TextButton disabled>Сохранить черновик</TextButton>
        </PanelFooter>
      </Slot>

      <Slot name="right">
        <PanelBody>
          <PanelHeader title="Сравнение доставки" aside={<ProvenanceTag kind="synthetic" note="Расчёт по модели, не допуск к полёту" />} />
          <EmptyState icon={<Scale aria-hidden className="size-5" />} title="Результатов пока нет">
            Заполните форму — здесь появится сравнение дрона, автомобиля и вертолёта.
          </EmptyState>
        </PanelBody>
      </Slot>

      <Slot name="bottom">
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v)
            setSheetOpen(true)
          }}
        >
          <BottomSheet
            title="Детали расчёта"
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            bar={
              <TabsList aria-label="Детали расчёта">
                {TABS.map((t) => (
                  <TabsTrigger key={t.value} value={t.value}>
                    {t.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            }
          >
            {TABS.map((t) => (
              <TabsContent key={t.value} value={t.value}>
                <p className="type-secondary text-ink-3">Появится после расчёта.</p>
              </TabsContent>
            ))}
          </BottomSheet>
        </Tabs>
      </Slot>
    </>
  )
}
