import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DRAG_THRESHOLD_PX,
  initialPanelsState,
  panelsReducer,
  selectCameraPadding,
  subscribeCameraPadding,
  usePanels,
  type PanelMode,
  type PanelsEvent,
  type PanelsState,
} from './panels'

const st = (left: PanelMode, right: PanelMode, narrow = false): PanelsState => ({ left, right, narrow })
const run = (s: PanelsState, ...events: PanelsEvent[]) => events.reduce(panelsReducer, s)

describe('panelsReducer — таблица §13.5', () => {
  it('начальное состояние: обе закреплены; на узком экране — только левая', () => {
    expect(initialPanelsState()).toEqual(st('pinned', 'pinned'))
    expect(initialPanelsState(true)).toEqual(st('pinned', 'collapsed', true))
  })

  it('успешный расчёт → форма свёрнута, результаты закреплены из любых состояний', () => {
    for (const l of ['pinned', 'peek', 'collapsed'] as const)
      for (const r of ['pinned', 'peek', 'collapsed'] as const)
        expect(panelsReducer(st(l, r), { type: 'calculated' })).toEqual(st('collapsed', 'pinned'))
  })

  it('наведение: collapsed → peek; pinned и peek не меняются', () => {
    expect(panelsReducer(st('collapsed', 'pinned'), { type: 'peek', side: 'left' })).toEqual(st('peek', 'pinned'))
    expect(panelsReducer(st('pinned', 'pinned'), { type: 'peek', side: 'left' })).toEqual(st('pinned', 'pinned'))
    const s = st('peek', 'collapsed')
    expect(panelsReducer(s, { type: 'peek', side: 'left' })).toBe(s)
  })

  it('курсор ушёл: peek → collapsed; pinned остаётся', () => {
    expect(panelsReducer(st('peek', 'pinned'), { type: 'unpeek', side: 'left' })).toEqual(st('collapsed', 'pinned'))
    expect(panelsReducer(st('pinned', 'pinned'), { type: 'unpeek', side: 'left' })).toEqual(st('pinned', 'pinned'))
  })

  it('щелчок / Enter / Пробел: collapsed и peek → pinned, pinned → collapsed', () => {
    expect(panelsReducer(st('collapsed', 'collapsed'), { type: 'toggle', side: 'right' })).toEqual(st('collapsed', 'pinned'))
    expect(panelsReducer(st('collapsed', 'peek'), { type: 'toggle', side: 'right' })).toEqual(st('collapsed', 'pinned'))
    expect(panelsReducer(st('collapsed', 'pinned'), { type: 'toggle', side: 'right' })).toEqual(st('collapsed', 'collapsed'))
  })

  it('устройство без наведения: касание переключает pinned ↔ collapsed', () => {
    const s = st('collapsed', 'collapsed')
    const a = panelsReducer(s, { type: 'toggle', side: 'left' })
    expect(a.left).toBe('pinned')
    expect(panelsReducer(a, { type: 'toggle', side: 'left' }).left).toBe('collapsed')
  })

  it('перетаскивание внутрь более чем на 48 px → pinned; ровно 48 и меньше — без изменений', () => {
    expect(panelsReducer(st('collapsed', 'pinned'), { type: 'drag', side: 'left', inward: DRAG_THRESHOLD_PX + 1 })).toEqual(
      st('pinned', 'pinned'),
    )
    expect(panelsReducer(st('peek', 'pinned'), { type: 'drag', side: 'left', inward: 120 })).toEqual(st('pinned', 'pinned'))
    const s = st('collapsed', 'pinned')
    expect(panelsReducer(s, { type: 'drag', side: 'left', inward: DRAG_THRESHOLD_PX })).toBe(s)
    expect(panelsReducer(s, { type: 'drag', side: 'left', inward: 10 })).toBe(s)
  })

  it('перетаскивание закреплённой наружу → collapsed', () => {
    expect(panelsReducer(st('pinned', 'pinned'), { type: 'drag', side: 'right', inward: -60 })).toEqual(st('pinned', 'collapsed'))
    const s = st('pinned', 'pinned')
    expect(panelsReducer(s, { type: 'drag', side: 'right', inward: -30 })).toBe(s)
  })

  it('Escape внутри peek → collapsed; у закреплённой ничего не делает', () => {
    expect(panelsReducer(st('peek', 'pinned'), { type: 'escape', side: 'left' })).toEqual(st('collapsed', 'pinned'))
    expect(panelsReducer(st('pinned', 'pinned'), { type: 'escape', side: 'left' })).toEqual(st('pinned', 'pinned'))
  })

  it('«Показать панели» → обе pinned', () => {
    expect(panelsReducer(st('collapsed', 'peek'), { type: 'showAll' })).toEqual(st('pinned', 'pinned'))
  })

  it('«Скрыть панели» → обе collapsed, в том числе peek', () => {
    expect(panelsReducer(st('pinned', 'peek'), { type: 'hideAll' })).toEqual(st('collapsed', 'collapsed'))
    const s = st('collapsed', 'collapsed')
    expect(panelsReducer(s, { type: 'hideAll' })).toBe(s)
  })

  it('программные pin и collapse', () => {
    expect(run(st('collapsed', 'collapsed'), { type: 'pin', side: 'left' }, { type: 'collapse', side: 'left' })).toEqual(
      st('collapsed', 'collapsed'),
    )
  })

  it('неизменное состояние возвращается той же ссылкой (стор не перерисовывает)', () => {
    const s = st('pinned', 'collapsed')
    expect(panelsReducer(s, { type: 'unpeek', side: 'left' })).toBe(s)
    expect(panelsReducer(s, { type: 'collapse', side: 'right' })).toBe(s)
    expect(panelsReducer(s, { type: 'viewport', narrow: false })).toBe(s)
  })

  it('типичный сценарий: расчёт → наведение → уход → закрепление перетаскиванием', () => {
    const s = run(
      initialPanelsState(),
      { type: 'calculated' },
      { type: 'peek', side: 'left' },
      { type: 'unpeek', side: 'left' },
      { type: 'peek', side: 'right' },
      { type: 'drag', side: 'right', inward: 80 },
    )
    expect(s).toEqual(st('collapsed', 'pinned'))
  })
})

describe('узкий экран (< 1280 px): закреплена только одна сторона', () => {
  it('закрепление одной стороны сворачивает другую', () => {
    expect(panelsReducer(st('pinned', 'collapsed', true), { type: 'toggle', side: 'right' })).toEqual(
      st('collapsed', 'pinned', true),
    )
    expect(panelsReducer(st('pinned', 'peek', true), { type: 'drag', side: 'right', inward: 60 })).toEqual(
      st('collapsed', 'pinned', true),
    )
  })
  it('peek другой стороны не трогает закреплённую', () => {
    expect(panelsReducer(st('pinned', 'collapsed', true), { type: 'peek', side: 'right' })).toEqual(st('pinned', 'peek', true))
  })
  it('сужение окна при двух закреплённых сворачивает правую', () => {
    expect(panelsReducer(st('pinned', 'pinned'), { type: 'viewport', narrow: true })).toEqual(st('pinned', 'collapsed', true))
  })
  it('«Показать панели» закрепляет левую', () => {
    expect(panelsReducer(st('collapsed', 'pinned', true), { type: 'showAll' })).toEqual(st('pinned', 'collapsed', true))
  })
})

describe('отступы камеры', () => {
  const base = {
    viewport: { width: 1366, height: 768 },
    present: { left: true, right: true, bottom: true, center: false },
  }

  it('обе закреплены при 1366×768 — свободная область макета (кадр 1)', () => {
    const p = selectCameraPadding({ ...base, left: 'pinned', right: 'pinned' })
    expect(p).toEqual({ mode: 'wide', top: 48, bottom: 28, left: 436, right: 412 })
    // ширина свободной области между панелями: 1366 − 436 − 412 = 518 px — блок А/Б (500) помещается
    expect(1366 - p.left - p.right).toBe(518)
  })

  it('peek отступы не меняет', () => {
    const collapsed = selectCameraPadding({ ...base, left: 'collapsed', right: 'collapsed' })
    const peek = selectCameraPadding({ ...base, left: 'peek', right: 'peek' })
    expect(peek).toEqual(collapsed)
    expect(collapsed.left).toBe(92)
    expect(collapsed.right).toBe(28)
  })

  it('отсутствующая в режиме панель не учитывается', () => {
    const p = selectCameraPadding({ ...base, present: { ...base.present, right: false }, left: 'pinned', right: 'pinned' })
    expect(p.right).toBe(28)
  })

  it('узкий экран < 900: панели — листы, камера их не учитывает', () => {
    const p = selectCameraPadding({ ...base, viewport: { width: 800, height: 700 }, left: 'pinned', right: 'collapsed' })
    expect(p.mode).toBe('compact')
    expect(p.left).toBe(28)
  })
})

describe('стор и подписка карты', () => {
  afterEach(() => {
    usePanels.setState({ ...initialPanelsState(), viewport: { width: 1366, height: 768 } })
  })

  it('subscribeCameraPadding: срабатывает на закрепление и свёртывание, но не на peek', () => {
    usePanels.setState({
      ...initialPanelsState(),
      viewport: { width: 1366, height: 768 },
      present: { left: true, right: true, bottom: false, center: false },
    })
    const listener = vi.fn()
    const off = subscribeCameraPadding(listener)
    const { dispatch } = usePanels.getState()

    dispatch({ type: 'calculated' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0]?.[0]).toMatchObject({ left: 92, right: 412 })

    dispatch({ type: 'peek', side: 'left' })
    expect(usePanels.getState().left).toBe('peek')
    expect(listener).toHaveBeenCalledTimes(1)

    dispatch({ type: 'toggle', side: 'left' })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener.mock.calls[1]?.[0]).toMatchObject({ left: 436 })

    usePanels.getState().setViewport({ width: 1100, height: 700 })
    expect(listener).toHaveBeenCalledTimes(3)
    off()
    dispatch({ type: 'showAll' })
    expect(listener).toHaveBeenCalledTimes(3)
  })
})
