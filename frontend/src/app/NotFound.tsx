import { MapPinOff } from 'lucide-react'
import { useNavigate } from 'react-router'
import { Slot } from '@/app/shell'
import { Button, EmptyState, GlassPanel, PanelBody } from '@/shared/ui'

export function NotFound() {
  const navigate = useNavigate()
  return (
    <Slot name="center">
      <GlassPanel as="section" aria-label="Страница не найдена" density="strong" className="h-fit w-[480px] max-w-full">
        <PanelBody>
          <EmptyState
            icon={<MapPinOff aria-hidden className="size-5" />}
            title="Страница не найдена"
            action={
              <Button variant="primary" onClick={() => navigate('/')}>
                К планированию
              </Button>
            }
          >
            Проверьте адрес или вернитесь к планированию доставки.
          </EmptyState>
        </PanelBody>
      </GlassPanel>
    </Slot>
  )
}
