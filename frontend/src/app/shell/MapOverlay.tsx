import { LAYOUT, type Insets } from '@/shared/lib/layout'
import { useSlotRef } from './slots'

/**
 * Свободная область карты между закреплёнными панелями (DESIGN §2, кадр 1):
 * сверху по центру — плашки и блок А/Б; справа сверху — управление картой; снизу — легенда и HUD,
 * ниже — нижний лист. Атрибуция — в футере (app/shell/Footer.tsx). Пустые места пропускают мышь к карте.
 *
 * Рендерится двумя частями, чтобы порядок фокуса совпал с DESIGN §8: `part="map"` (плашки, блок А/Б,
 * управление картой, легенда, HUD) стоит в DOM перед правой панелью, `part="sheet"` (нижний лист) — после.
 */
export function MapOverlay({ free, sheetPresent, part = 'map' }: { free: Insets; sheetPresent: boolean; part?: 'map' | 'sheet' }) {
  if (part === 'sheet') return <SheetArea free={free} />
  return <FreeArea free={free} sheetPresent={sheetPresent} />
}

function SheetArea({ free }: { free: Insets }) {
  const bottom = useSlotRef('bottom')
  return (
    <div
      data-shell-sheet-area
      className="pointer-events-none absolute z-10 transition-[left,right] duration-(--dur) ease-glass"
      style={{ left: free.left, right: free.right, top: free.top, bottom: free.bottom }}
    >
      {/* Нижний лист: полоса 42 px, развёрнутый — до 60 % высоты свободной области. */}
      <div
        ref={bottom}
        className="absolute inset-x-0 bottom-0 flex max-h-[60%] flex-col justify-end *:pointer-events-auto *:flex *:max-h-full *:min-h-0 *:flex-col"
      />
    </div>
  )
}

function FreeArea({ free, sheetPresent }: { free: Insets; sheetPresent: boolean }) {
  const banner = useSlotRef('banner')
  const top = useSlotRef('mapTop')
  const controls = useSlotRef('mapControls')
  const legend = useSlotRef('mapLegend')
  const hud = useSlotRef('mapHud')

  // Легенда и HUD — в 12 px над полосой нижнего листа (42 px) или над футером. Атрибуция — в футере.
  const rowBottom = (sheetPresent ? LAYOUT.sheetBarHeight : 0) + LAYOUT.gap

  return (
    <div
      data-shell-free-area
      className="pointer-events-none absolute z-10 transition-[left,right] duration-(--dur) ease-glass"
      style={{ left: free.left, right: free.right, top: free.top, bottom: free.bottom }}
    >
      <div className="absolute inset-x-0 top-3 flex flex-col items-center gap-3">
        <div ref={banner} className="flex flex-col items-center gap-2 empty:hidden *:pointer-events-auto" />
        <div ref={top} className="flex max-w-full flex-col items-center gap-3 empty:hidden *:pointer-events-auto" />
      </div>
      <div ref={controls} className="absolute top-[80px] right-0 flex flex-col items-end gap-2 *:pointer-events-auto" />
      <div className="absolute inset-x-0 flex items-end justify-between gap-3" style={{ bottom: rowBottom }}>
        <div ref={legend} className="flex flex-col items-start gap-2 *:pointer-events-auto" />
        <div ref={hud} className="flex flex-col items-end gap-2 *:pointer-events-auto" />
      </div>
    </div>
  )
}
