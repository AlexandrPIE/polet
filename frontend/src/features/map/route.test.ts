import { describe, expect, it } from 'vitest'
import type { AirRoute } from '@/api/queries'
import { droneBranchesOf } from './route'

const route = (detour: AirRoute | null = null) => ({ origin_id: 'base', destination_id: 'pad-north', detour }) as unknown as AirRoute

describe('droneBranchesOf', () => {
  const detour = route()
  const direct = route(detour)

  it('две ветки — только у дрона, при показанном выборе и построенном обходе', () => {
    expect(droneBranchesOf(direct, 'drone', 'detour')).toEqual({ active: 'detour', direct, detour })
    expect(droneBranchesOf(direct, 'drone', 'direct')?.active).toBe('direct')
    expect(droneBranchesOf(direct, 'helicopter', 'direct')).toBeNull()
    expect(droneBranchesOf(direct, 'drone', null)).toBeNull()
    expect(droneBranchesOf(route(), 'drone', 'direct')).toBeNull()
    expect(droneBranchesOf(null, 'drone', 'direct')).toBeNull()
  })
})
