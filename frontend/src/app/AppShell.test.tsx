// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Slot } from '@/app/shell'
import { initialPanelsState, panelsActions, usePanels } from '@/features/workspace/panels'
import { TooltipProvider } from '@/shared/ui'
import { AppShell } from './AppShell'

function TestRoute() {
  return (
    <>
      <Slot name="left">
        <button type="button">Кнопка слева</button>
        <input aria-label="Поле слева" />
      </Slot>
      <Slot name="right">
        <button type="button">Кнопка справа</button>
      </Slot>
    </>
  )
}

function renderShell(initialPath = '/') {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        Component: AppShell,
        children: [
          { index: true, Component: TestRoute },
          { path: 'calc', Component: TestRoute },
          { path: 'orders/:id', Component: TestRoute },
          { path: 'journal', Component: TestRoute },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  )
  // Сервера в тестах нет: справочник и часы не загрузятся — оболочка обязана это пережить.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  return { ...view, router }
}

const panel = (side: 'left' | 'right') => document.getElementById(`shell-panel-${side}`)!
const handle = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1366 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 })
  usePanels.setState({ ...initialPanelsState(), viewport: { width: 1366, height: 768 } })
})
afterEach(() => cleanup())

describe('AppShell: панели и слоты', () => {
  it('содержимое маршрута попадает в слоты, панели закреплены и доступны', async () => {
    renderShell()
    expect(await screen.findByRole('button', { name: 'Кнопка слева' })).toBeTruthy()
    expect(panel('left').contains(screen.getByRole('button', { name: 'Кнопка слева' }))).toBe(true)
    expect(panel('right').contains(screen.getByRole('button', { name: 'Кнопка справа' }))).toBe(true)
    expect(panel('left').hasAttribute('inert')).toBe(false)
    expect(handle('Панель параметров').getAttribute('aria-expanded')).toBe('true')
    expect(handle('Панель параметров').getAttribute('aria-controls')).toBe('shell-panel-left')
  })

  it('после расчёта форма свёрнута (inert, aria-expanded=false, фокус на ручку), результаты открыты', async () => {
    renderShell()
    const inner = await screen.findByRole('button', { name: 'Кнопка слева' })
    inner.focus()
    act(() => panelsActions.calculated())
    expect(panel('left').hasAttribute('inert')).toBe(true)
    expect(panel('right').hasAttribute('inert')).toBe(false)
    expect(panel('right').dataset.state).toBe('pinned')
    expect(panel('left').dataset.state).toBe('collapsed')
    const h = handle('Панель параметров')
    expect(h.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(h)
  })

  it('щелчок по ручке закрепляет и сворачивает; кнопка в шапке скрывает и показывает обе', async () => {
    renderShell()
    await screen.findByRole('button', { name: 'Кнопка слева' })
    act(() => panelsActions.calculated())
    fireEvent.click(handle('Панель результатов'))
    expect(panel('right').dataset.state).toBe('collapsed')
    expect(panel('right').hasAttribute('inert')).toBe(true)
    fireEvent.click(handle('Панель результатов'))
    expect(panel('right').dataset.state).toBe('pinned')
    expect(panel('right').hasAttribute('inert')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть панели' }))
    expect(panel('left').dataset.state).toBe('collapsed')
    expect(panel('right').dataset.state).toBe('collapsed')
    fireEvent.click(screen.getByRole('button', { name: 'Показать панели' }))
    expect(panel('left').dataset.state).toBe('pinned')
    expect(panel('right').dataset.state).toBe('pinned')
    expect(screen.getByRole('button', { name: 'Скрыть панели' })).toBeTruthy()
  })

  it('свободная область карты — между закреплёнными панелями (кадр 1 макета)', async () => {
    renderShell()
    await screen.findByRole('button', { name: 'Кнопка слева' })
    const free = document.querySelector<HTMLElement>('[data-shell-free-area]')!
    expect(free.style.left).toBe('436px')
    expect(free.style.right).toBe('412px')
    act(() => panelsActions.collapse('left'))
    expect(free.style.left).toBe('92px')
  })

  it('после расчёта переход в другой режим (журнал) раскрывает свёрнутую левую панель', async () => {
    const { router } = renderShell('/calc')
    await screen.findByRole('button', { name: 'Кнопка слева' })
    act(() => panelsActions.calculated())
    // Расчёт сохранён: тот же режим, другой адрес — форма остаётся свёрнутой.
    await act(() => router.navigate('/orders/abc'))
    expect(panel('left').dataset.state).toBe('collapsed')
    await act(() => router.navigate('/journal'))
    expect(panel('left').dataset.state).toBe('pinned')
    expect(panel('left').hasAttribute('inert')).toBe(false)
    expect(panel('right').dataset.state).toBe('pinned')
  })
})
