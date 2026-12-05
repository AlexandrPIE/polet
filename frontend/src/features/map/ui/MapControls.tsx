/**
 * Управление картой (DESIGN §4.1): вертикальная стеклянная капсула — «2D / 3D», компас (сброс поворота),
 * «+», «−», слои. Всё — кнопки, доступные с клавиатуры. На самой карте при фокусе работают клавиши
 * MapLibre: стрелки — сдвиг, «+»/«−» — масштаб, Shift + стрелки — поворот и наклон.
 */
import { Check, Layers, Minus, Navigation2, Plus } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useShallow } from 'zustand/react/shallow'
import { cn } from '@/shared/lib/cn'
import { motionDuration } from '@/shared/lib/motion'
import { GlassPanel, Tooltip } from '@/shared/ui'
import { CAMERA_MS } from '../config'
import { getCurrentMap, markCameraTouched, useMapRuntime } from '../runtime'

const btn =
  'grid h-[38px] w-full place-items-center text-ink-2 outline-none focus-ring transition-[background,color] duration-(--dur-fast) ease-glass hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:text-ink-4 disabled:hover:bg-transparent'

export function MapControls({ satelliteAvailable }: { satelliteAvailable: boolean }) {
  const { view3d, satellite, bearing, terrain } = useMapRuntime(
    useShallow((s) => ({ view3d: s.view3d, satellite: s.satellite, bearing: s.bearing, terrain: s.terrain })),
  )
  // Кнопки двигают камеру по воле пользователя: дальше карта сама кадр не перевписывает.
  const map = () => {
    markCameraTouched()
    return getCurrentMap()
  }

  return (
    <GlassPanel
      as="div"
      role="toolbar"
      aria-label="Управление картой"
      aria-orientation="vertical"
      density="thin"
      radius="card"
      className="flex w-10 flex-col divide-y divide-sep overflow-hidden"
    >
      <Tooltip content={view3d ? 'Вид сверху, север вверху, рельеф плоский' : 'Наклонный вид с рельефом'} side="left">
        <button
          type="button"
          className={cn(btn, 'text-[12px] leading-none font-semibold', view3d && 'bg-field text-blue hover:text-blue')}
          aria-label={view3d ? 'Перейти в 2D: вид сверху' : 'Перейти в 3D: наклон и рельеф'}
          aria-pressed={view3d}
          onClick={() => useMapRuntime.setState({ view3d: !view3d })}
        >
          {view3d ? '3D' : '2D'}
        </button>
      </Tooltip>
      <Tooltip content="Север вверху" side="left">
        <button
          type="button"
          className={btn}
          aria-label="Компас: повернуть карту севером вверх"
          onClick={() => map()?.easeTo({ bearing: 0, duration: motionDuration(CAMERA_MS / 2) })}
        >
          <Navigation2
            aria-hidden
            className="size-4 text-ink-2 transition-transform duration-(--dur-fast)"
            style={{ transform: `rotate(${-bearing}deg)` }}
            fill="currentColor"
            strokeWidth={1.5}
          />
        </button>
      </Tooltip>
      <Tooltip content="Приблизить" side="left">
        <button type="button" className={btn} aria-label="Приблизить" onClick={() => map()?.zoomIn({ duration: motionDuration(240) })}>
          <Plus aria-hidden className="size-[18px]" />
        </button>
      </Tooltip>
      <Tooltip content="Отдалить" side="left">
        <button type="button" className={btn} aria-label="Отдалить" onClick={() => map()?.zoomOut({ duration: motionDuration(240) })}>
          <Minus aria-hidden className="size-[18px]" />
        </button>
      </Tooltip>
      <DropdownMenu.Root>
        <Tooltip content="Слои карты" side="left">
          <DropdownMenu.Trigger className={btn} aria-label="Слои карты">
            <Layers aria-hidden className="size-4" />
          </DropdownMenu.Trigger>
        </Tooltip>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="left"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            data-density="strong"
            className="glass z-50 w-64 rounded-card p-1 data-[state=open]:animate-[polet-fade-in_var(--dur-fast)_var(--ease)]"
          >
            <DropdownMenu.Label className="px-3 pt-1.5 pb-1 type-label">Подложка</DropdownMenu.Label>
            <DropdownMenu.RadioGroup
              value={satellite ? 'satellite' : 'dusk'}
              onValueChange={(v) => useMapRuntime.setState({ satellite: v === 'satellite' })}
            >
              <DropdownMenu.RadioItem value="dusk" className={itemClass}>
                <span>
                  Схема «Сумерки»
                  <span className="block type-hint">векторная карта OpenMapTiles</span>
                </span>
                <DropdownMenu.ItemIndicator>
                  <Check aria-hidden className="size-4 text-blue" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
              <DropdownMenu.RadioItem value="satellite" disabled={!satelliteAvailable} className={itemClass}>
                <span>
                  Спутник
                  <span className="block type-hint">
                    {satelliteAvailable
                      ? 'снимки MapTiler'
                      : 'Недоступно: нужен ключ MapTiler (VITE_MAPTILER_KEY в frontend/.env.local)'}
                  </span>
                </span>
                <DropdownMenu.ItemIndicator>
                  <Check aria-hidden className="size-4 text-blue" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator className="my-1 h-px bg-sep" />
            <p className="px-3 py-1.5 type-hint">
              {terrain === 'failed'
                ? 'Рельеф недоступен: высоты не загрузились'
                : `Рельеф ×3 — вертикальный масштаб условный${view3d ? '' : '; в 2D рельеф плоский'}`}
            </p>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </GlassPanel>
  )
}

const itemClass =
  'relative grid cursor-default grid-cols-[1fr_auto] items-center gap-x-3 rounded-field py-2 pr-2 pl-3 text-[14px] leading-5 text-ink outline-none select-none data-[highlighted]:bg-blue-soft data-[state=checked]:font-semibold data-[disabled]:cursor-not-allowed data-[disabled]:text-ink-3'
