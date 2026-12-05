/**
 * Слоты оболочки. Маршрут (или карта) кладёт содержимое в нужное место экрана через портал:
 *
 *   <Slot name="left">…форма…</Slot>
 *   <Slot name="right">…результаты…</Slot>
 *   <Slot name="bottom"><BottomSheet …/></Slot>
 *
 * Оболочка владеет положением, стеклом боковых панелей, ручками и автоматом панелей;
 * содержимое — только тем, что внутри. Контекст React через портал сохраняется.
 *
 * Слоты:
 *  - `topbarCenter`  — центр верхней строки: название заявки и состояние сохранения;
 *  - `left`, `right` — содержимое левой (336 px) и правой (376 px) панели; оболочка даёт стекло и ручку.
 *                      Внутри используйте PanelHeader / PanelBody / PanelFooter из shared/ui;
 *  - `bottom`        — нижний лист над свободной областью (BottomSheet), до 60 % её высоты;
 *  - `center`        — широкий лист по центру, карта под ним затемнена (сравнение сценариев, «О проекте»).
 *                      Стекло и ширину (960 / 720 px) задаёт содержимое;
 *  - свободная область карты (между ЗАКРЕПЛЁННЫМИ панелями): `banner` (плашки сверху по центру),
 *    `mapTop` (блок А/Б и метка под ним), `mapControls` (справа сверху), `mapLegend` (слева снизу),
 *    `mapHud` (справа снизу), `mapAttribution` (строка над нижним листом).
 *
 * Заполненность `left`, `right`, `bottom`, `center` отражается в сторе панелей (present):
 * пустая сторона не рисуется и не сдвигает камеру.
 */
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePanels, type PresenceSlot } from '@/features/workspace/panels'

export const SLOT_NAMES = [
  'topbarCenter',
  'left',
  'right',
  'bottom',
  'center',
  'banner',
  'mapTop',
  'mapControls',
  'mapLegend',
  'mapHud',
  'mapAttribution',
] as const

export type SlotName = (typeof SLOT_NAMES)[number]

const PRESENCE: Partial<Record<SlotName, PresenceSlot>> = { left: 'left', right: 'right', bottom: 'bottom', center: 'center' }

type Targets = Partial<Record<SlotName, HTMLElement | null>>

interface SlotsContextValue {
  targets: Targets
  acquire: (name: SlotName) => () => void
}

const SlotsContext = createContext<SlotsContextValue | null>(null)
const RegisterContext = createContext<((name: SlotName) => (el: HTMLElement | null) => void) | null>(null)

export function ShellSlotsProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<Targets>({})
  const counts = useRef(new Map<SlotName, number>())
  const setPresent = usePanels((s) => s.setPresent)

  const refs = useMemo(() => {
    const map = new Map<SlotName, (el: HTMLElement | null) => void>()
    for (const name of SLOT_NAMES) {
      map.set(name, (el) => setTargets((prev) => (prev[name] === el ? prev : { ...prev, [name]: el })))
    }
    return map
  }, [])

  const register = useCallback((name: SlotName) => refs.get(name)!, [refs])

  const acquire = useCallback(
    (name: SlotName) => {
      const n = (counts.current.get(name) ?? 0) + 1
      counts.current.set(name, n)
      const presence = PRESENCE[name]
      if (presence && n === 1) setPresent(presence, true)
      return () => {
        const left = (counts.current.get(name) ?? 1) - 1
        counts.current.set(name, left)
        if (presence && left === 0) setPresent(presence, false)
      }
    },
    [setPresent],
  )

  const value = useMemo(() => ({ targets, acquire }), [targets, acquire])
  return (
    <RegisterContext.Provider value={register}>
      <SlotsContext.Provider value={value}>{children}</SlotsContext.Provider>
    </RegisterContext.Provider>
  )
}

/** Ref для узла-цели слота (используется только оболочкой). */
export function useSlotRef(name: SlotName): (el: HTMLElement | null) => void {
  const register = useContext(RegisterContext)
  if (!register) throw new Error('useSlotRef вне ShellSlotsProvider')
  return register(name)
}

/** Положить содержимое в слот оболочки. */
export function Slot({ name, children }: { name: SlotName; children: ReactNode }) {
  const ctx = useContext(SlotsContext)
  if (!ctx) throw new Error('<Slot> вне ShellSlotsProvider')
  const { acquire, targets } = ctx
  useLayoutEffect(() => acquire(name), [acquire, name])
  const target = targets[name]
  return target ? createPortal(children, target) : null
}

/** Слот заполнен (для оболочки и карты). */
export function useSlotPresent(slot: PresenceSlot): boolean {
  return usePanels((s) => s.present[slot])
}
