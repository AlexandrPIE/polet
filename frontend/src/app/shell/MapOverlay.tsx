import { LAYOUT, type Insets } from '@/shared/lib/layout'
import { useSlotRef } from './slots'

/**
 * Свободная область карты между закреплёнными панелями (DESIGN §2, кадр 1):
 * сверху по центру — плашки и блок А/Б; справа сверху — управление картой; снизу — легенда и HUD,
 * под ними строка атрибуции, ещё ниже — нижний лист. Пустые места пропускают мышь к карте.
 *
 * Рендерится двумя частями, чтобы порядок фокуса совпал с DESIGN §8: `part="map"` (плашки, блок А/Б,
 * управление картой, легенда, HUD, атрибуция) стоит в DOM перед правой панелью, `part="sheet"` (нижний лист) — после.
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
  const attribution = useSlotRef('mapAttribution')

  // Кадр 1: полоса листа 42 px, над ней 4 px, атрибуция 14 px, ещё 4 px — низ легенды и HUD (76 от низа экрана).
  const attributionBottom = sheetPresent ? LAYOUT.sheetBarHeight + 4 : 0
  const rowBottom = attributionBottom + 14 + 4

  return (
    <div
      data-shell-free-area
      className="pointer-events-none absolute z-10 transition-[left,right] duration-(--dur) ease-glass"
      style={{ left: free.left, right: free.right, top: free.top, bottom: free.bottom }}
    >
      <div className="absolute inset-x-0 top-0 flex flex-col items-center gap-3">
        <div ref={banner} className="flex flex-col items-center gap-2 empty:hidden *:pointer-events-auto" />
        <div ref={top} className="flex max-w-full flex-col items-center gap-3 empty:hidden *:pointer-events-auto" />
      </div>
      <div ref={controls} className="absolute top-[66px] right-0 flex flex-col items-end gap-2 *:pointer-events-auto" />
      <div className="absolute inset-x-0 flex items-end justify-between gap-3" style={{ bottom: rowBottom }}>
        <div ref={legend} className="flex flex-col items-start gap-2 *:pointer-events-auto" />
        <div ref={hud} className="flex flex-col items-end gap-2 *:pointer-events-auto" />
      </div>
      {/* Атрибуция не обрезается: если не помещается в строку, переносится вверх. */}
      <div
        ref={attribution}
        className="absolute right-0 left-0 flex min-h-3.5 items-end text-[10px] leading-[14px] font-medium text-map-attribution *:pointer-events-auto"
        style={{ bottom: attributionBottom }}
      />
    </div>
  )
}
