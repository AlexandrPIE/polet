/**
 * «Сбросить демо-данные» (ARCHITECTURE §15.11): действие с подтверждением. Пока backend отвечает 501,
 * показывается «Сброс пока недоступен», страница продолжает работать.
 */
import { RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { InlineConfirm } from '@/features/orders/InlineConfirm'
import { Banner, Button, toast } from '@/shared/ui'
import { isNotImplemented, useDemoReset } from './api'

export function DemoReset() {
  const reset = useDemoReset()
  const [asking, setAsking] = useState(false)

  return (
    <div className="grid gap-2.5">
      <p className="type-body text-ink-2">
        Возвращает очередь и планы рейсов к исходному показу: удаляет все планы рейсов, их симуляции и все заявки, в том
        числе созданные вручную, заново создаёт заявки <span className="whitespace-nowrap">№ 101–104</span> и ставит часы сценария на 09:00 текущей даты. Сохранённые
        расчёты не меняются.
      </p>
      {reset.isError ? (
        isNotImplemented(reset.error) ? (
          <Banner tone="info" role="status" title="Сброс пока недоступен.">
            Сервер ещё не поддерживает это действие; демо-данные не изменились.
          </Banner>
        ) : (
          <Banner tone="fail" role="alert">
            {reset.error.message}
          </Banner>
        )
      ) : null}
      {asking ? (
        <InlineConfirm
          title="Сбросить демо-данные?"
          confirmLabel="Сбросить"
          busy={reset.isPending}
          onConfirm={() =>
            reset.mutate(undefined, {
              onSuccess: () => {
                setAsking(false)
                toast({ title: 'Демо-данные сброшены', description: 'Заявки № 101–104 снова в очереди' })
              },
              onError: () => setAsking(false),
            })
          }
          onCancel={() => setAsking(false)}
        >
          Планы рейсов, их симуляции и созданные заявки будут удалены. Отменить сброс нельзя.
        </InlineConfirm>
      ) : (
        <div>
          <Button
            variant="danger"
            icon={<RotateCcw aria-hidden className="size-4" />}
            onClick={() => {
              reset.reset()
              setAsking(true)
            }}
          >
            Сбросить демо-данные
          </Button>
        </div>
      )}
    </div>
  )
}
