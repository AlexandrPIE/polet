// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RequestRow } from '@/api/queries'
import { RequestList } from './RequestList'

const CLOCK = '2026-12-07T09:00:00+09:00'
const points = [
  { id: 'base', name: 'База снабжения и лаборатория (условная)', role: 'base' as const },
  { id: 'pad-north', name: 'Площадка «Северная»', role: 'site' as const },
  { id: 'pad-south', name: 'Площадка «Южная»', role: 'site' as const },
]

function row(patch: Partial<RequestRow> & { id: number }): RequestRow {
  return {
    version: 1,
    origin_id: 'base',
    destination_id: 'pad-north',
    recipient_unit: null,
    cargo: { name: 'Датчик давления', kind: 'part', units: 1, weight_kg: 4, divisible: false },
    created_at: CLOCK,
    ready_at: CLOCK,
    deadline_at: '2026-12-07T09:45:00+09:00',
    priority: 'emergency',
    reason: 'Остановлен насос',
    causes_downtime: true,
    downtime_rate_rub_per_min: 10000,
    state: 'open',
    plan_id: null,
    plan_direction: null,
    linked_forward_request_id: null,
    source_order_id: null,
    provenance: { kind: 'synthetic', source_id: null, note: null, as_of: null },
    updated_at: CLOCK,
    deadline_delta_s: 2700,
    ...patch,
  }
}

afterEach(() => cleanup())

function renderList(items: RequestRow[], selectedId: number | null = null, onSelect = vi.fn()) {
  render(
    <MemoryRouter>
      <RequestList items={items} points={points} clockAt={CLOCK} selectedId={selectedId} onSelect={onSelect} />
    </MemoryRouter>,
  )
  return onSelect
}

describe('RequestList', () => {
  it('показывает строки в порядке ответа сервера, не пересортировывая', () => {
    renderList([
      row({ id: 103, priority: 'routine' }),
      row({ id: 101 }),
      row({ id: 102, priority: 'urgent' }),
    ])
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('data-request-id'))).toEqual(['103', '101', '102'])
  })

  it('приоритет, состояние и просрочка различимы без цвета — словами', () => {
    renderList([row({ id: 101, deadline_delta_s: -720 }), row({ id: 104, priority: 'routine', state: 'open' })])
    const [first, second] = screen.getAllByRole('button')
    const t1 = first!.textContent!.replaceAll(' ', ' ')
    expect(t1).toContain('№ 101')
    expect(t1).toContain('Аварийная')
    expect(t1).toContain('Открыта')
    expect(t1).toContain('Просрочена на 12 мин')
    expect(second!.textContent).toContain('Плановая')
  })

  it('выбранная строка помечена aria-current, клик выбирает', () => {
    const onSelect = renderList([row({ id: 101 }), row({ id: 102 })], 102)
    const [a, b] = screen.getAllByRole('button')
    expect(a!.getAttribute('aria-current')).toBeNull()
    expect(b!.getAttribute('aria-current')).toBe('true')
    fireEvent.click(a!)
    expect(onSelect).toHaveBeenCalledWith(101)
  })

  it('назначенная заявка — ссылка «План № 1» рядом со строкой, не внутри кнопки', () => {
    renderList([row({ id: 101, state: 'assigned', plan_id: 1, plan_direction: 'forward' })])
    const link = screen.getByRole('link', { name: 'План № 1' })
    expect(link.getAttribute('href')).toBe('/plans/1')
    const button = screen.getByRole('button')
    expect(button.contains(link)).toBe(false)
    expect(within(button).getByText('Назначена, план № 1')).toBeTruthy()
  })
})
