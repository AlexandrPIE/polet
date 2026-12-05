/**
 * Происшествия «Требует уточнения» над списком заявок. Это не заявки: в план их не назначить, пока чат не
 * соберёт обязательные сведения и сервер не создаст заявку.
 */
import { Siren } from 'lucide-react'
import { isApiError } from '@/api/client'
import type { Point } from '@/api/queries'
import { pointShortName } from '@/features/requests/display'
import { cn } from '@/shared/lib/cn'
import { plural } from '@/shared/lib/format'
import { Banner, Button, Chip } from '@/shared/ui'
import { useOpenIncidents } from './api'

export function IncidentStrip({
  points,
  selectedId,
  onSelect,
}: {
  points: readonly Point[] | undefined
  selectedId: number | null
  onSelect: (id: number) => void
}) {
  const list = useOpenIncidents()
  if (list.isError) {
    return (
      <Banner tone="fail" role="alert" action={<Button onClick={() => void list.refetch()}>Повторить</Button>}>
        {isApiError(list.error) ? list.error.message : 'Не удалось загрузить происшествия'}
      </Banner>
    )
  }
  const items = list.data?.items ?? []
  if (!items.length) return null
  return (
    <section aria-label="Происшествия, требующие уточнения" className="grid gap-1.5">
      <h3 className="type-label">Требуют уточнения · {items.length}</h3>
      <ul className="grid gap-1.5">
        {items.map((it) => (
          <li key={it.id}>
            <button
              type="button"
              onClick={() => onSelect(it.id)}
              aria-current={selectedId === it.id ? 'true' : undefined}
              className={cn(
                'grid w-full grid-cols-[minmax(0,1fr)] gap-1 rounded-card border border-dashed border-risk-line bg-glass px-3 py-2 text-left focus-ring',
                'transition-colors duration-(--dur-fast) hover:bg-glass-strong',
                selectedId === it.id && 'border-solid border-blue bg-blue-soft',
              )}
            >
              <span className="flex min-w-0 items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-[18px] font-semibold text-ink">
                  <Siren aria-hidden className="size-4 shrink-0 text-risk" />
                  <span className="truncate">{it.title}</span>
                </span>
                <span className="shrink-0">
                  <Chip tone="risk" icon={false}>
                    Требует уточнения
                  </Chip>
                </span>
              </span>
              <span className="text-[12px] leading-4 text-ink-3">
                № {it.id} · {it.site_id ? pointShortName(points, it.site_id) : 'площадка не указана'} ·{' '}
                {it.missing_count
                  ? `не хватает ${it.missing_count} ${plural(it.missing_count, ['сведения', 'сведений', 'сведений'])}`
                  : 'сведений достаточно'}
              </span>
              {it.last_error ? <span className="text-[12px] leading-4 font-[550] text-fail">Модель не ответила — откройте, чтобы повторить</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
