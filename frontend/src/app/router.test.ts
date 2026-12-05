// @vitest-environment jsdom
import { matchRoutes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { MonitoringRoute } from '@/features/monitoring/MonitoringRoute'
import { JournalRoute } from '@/features/orders/JournalRoute'
import { PlanningRoute } from '@/features/planning/PlanningRoute'
import { PlanPreviewRoute } from '@/features/plans/PlanPreviewRoute'
import { PlanRoute } from '@/features/plans/PlanRoute'
import { QueueRoute } from '@/features/requests/QueueRoute'
import { ScenariosRoute } from '@/features/scenarios/ScenariosRoute'
import { AboutRoute } from '@/features/about/AboutRoute'
import { NotFound } from './NotFound'
import { routes } from './router'

const leaf = (url: string) => matchRoutes(routes, url)?.at(-1)?.route.Component

describe('маршруты ARCHITECTURE §13.1', () => {
  it.each([
    ['/', QueueRoute],
    ['/?point=north&priority=emergency&state=open', QueueRoute],
    ['/requests/101', QueueRoute],
    ['/requests/101/plan', PlanPreviewRoute],
    ['/plans/1', PlanRoute],
    ['/plans/1/monitor', MonitoringRoute],
    ['/calc', PlanningRoute],
    ['/orders/abc', PlanningRoute],
    ['/orders/abc/compare', ScenariosRoute],
    ['/orders/abc/monitor', MonitoringRoute],
    ['/journal', JournalRoute],
    ['/about', AboutRoute],
    ['/нет-такого', NotFound],
  ])('%s', (url, Component) => {
    expect(leaf(url.split('?')[0]!)).toBe(Component)
  })
})
