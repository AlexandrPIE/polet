import { describe, expect, it } from 'vitest'
import { queueFiltersFromSearch, queueFiltersToSearch, togglePointFilter, viewFromPath } from './url'

describe('фильтры очереди в адресе', () => {
  it('разбирает точку, состояния и приоритеты, отбрасывает неизвестное', () => {
    expect(queueFiltersFromSearch('?point=pad-north&state=open&state=bogus&priority=urgent&priority=urgent')).toEqual({
      pointId: 'pad-north',
      states: ['open'],
      priorities: ['urgent'],
    })
    expect(queueFiltersFromSearch('')).toEqual({ pointId: null, states: [], priorities: [] })
  })

  it('пишет фильтры, не трогая чужие параметры', () => {
    const p = queueFiltersToSearch({ pointId: 'base', states: ['open'], priorities: [] }, 'x=1&point=old')
    expect(p.get('x')).toBe('1')
    expect(p.get('point')).toBe('base')
    expect(p.getAll('state')).toEqual(['open'])
  })

  it('повторный клик по той же точке снимает фильтр', () => {
    const once = togglePointFilter('state=open', 'pad-north')
    expect(once.get('point')).toBe('pad-north')
    const twice = togglePointFilter(once, 'pad-north')
    expect(twice.get('point')).toBeNull()
    expect(twice.getAll('state')).toEqual(['open'])
  })
})

describe('режим по адресу', () => {
  it.each([
    ['/', { kind: 'calc', orderId: null }],
    ['/requests', { kind: 'queue', requestId: null }],
    ['/requests/101', { kind: 'queue', requestId: 101 }],
    ['/requests/101/plan', { kind: 'planPreview', requestId: 101 }],
    ['/calc', { kind: 'calc', orderId: null }],
    ['/orders/abc', { kind: 'calc', orderId: 'abc' }],
    ['/orders/abc/compare', { kind: 'other' }],
    ['/orders/abc/monitor', { kind: 'orderMonitor', orderId: 'abc' }],
    ['/plans/7', { kind: 'plan', planId: 7 }],
    ['/plans/7/monitor', { kind: 'planMonitor', planId: 7 }],
    ['/journal', { kind: 'journal' }],
    ['/about', { kind: 'about' }],
    ['/nope', { kind: 'other' }],
  ])('%s', (path, view) => {
    expect(viewFromPath(path)).toEqual(view)
  })
})
