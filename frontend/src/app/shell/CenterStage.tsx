import { cn } from '@/shared/lib/cn'
import type { ShellGeometry } from '@/shared/lib/layout'
import { useSlotRef } from './slots'

/**
 * Широкий лист по центру (сравнение сценариев, «О проекте»): карта под ним затемнена.
 * Ширину (960 / 720 px) и стекло задаёт содержимое слота `center`.
 */
export function CenterStage({ present, geometry }: { present: boolean; geometry: ShellGeometry }) {
  const ref = useSlotRef('center')
  const compact = geometry.mode === 'compact'
  return (
    <>
      <div
        aria-hidden
        className={cn(
          'absolute inset-0 z-[15] bg-scrim transition-opacity duration-(--dur) ease-glass',
          present ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      />
      <div
        ref={ref}
        hidden={!present}
        className="absolute z-20 flex justify-center *:max-h-full"
        style={{
          top: geometry.contentTop + 12,
          bottom: geometry.contentBottom + 12,
          left: compact ? 12 : geometry.left.handleCollapsed.left + 12,
          right: 12,
        }}
      />
    </>
  )
}
