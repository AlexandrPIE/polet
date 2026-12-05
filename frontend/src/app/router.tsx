/**
 * Маршруты (ARCHITECTURE §13.1). AppShell — корневой layout: карта и панели живут в нём,
 * дочерние маршруты отдают содержимое слотов.
 */
import { createBrowserRouter, redirect, type RouteObject } from 'react-router'
import { AboutRoute } from '@/features/about/AboutRoute'
import { AnalyticsRoute } from '@/features/analytics/AnalyticsRoute'
import { FlightDetailRoute } from '@/features/analytics/FlightDetailRoute'
import { MonitoringRoute } from '@/features/monitoring/MonitoringRoute'
import { JournalRoute } from '@/features/orders/JournalRoute'
import { PlanningRoute } from '@/features/planning/PlanningRoute'
import { PlanPreviewRoute } from '@/features/plans/PlanPreviewRoute'
import { PlanRoute } from '@/features/plans/PlanRoute'
import { IncidentRoute, QueueRoute } from '@/features/requests/QueueRoute'
import { AppShell } from './AppShell'
import { NotFound } from './NotFound'

const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      {
        path: '/dev/ui',
        lazy: async () => ({ Component: (await import('@/features/dev/DevUiPage')).DevUiPage }),
      },
    ]
  : []

export const routes: RouteObject[] = [
  {
    path: '/',
    Component: AppShell,
    children: [
      // При входе открывается «Расчёт» (решение владельца); очередь заявок — `/requests`
      { index: true, loader: () => redirect('/calc') },
      // Планирование, вкладка «Заявки»: очередь и выбранная заявка
      { path: 'requests', Component: QueueRoute },
      { path: 'requests/:id', Component: QueueRoute },
      { path: 'incidents/:id', Component: IncidentRoute },
      // План рейса: предпросмотр, подтверждённый план, мониторинг плана
      { path: 'requests/:id/plan', Component: PlanPreviewRoute },
      { path: 'plans/:id', Component: PlanRoute },
      { path: 'plans/:id/monitor', Component: MonitoringRoute },
      // Планирование, вкладка «Расчёт»: свободный расчёт
      { path: 'calc', Component: PlanningRoute },
      { path: 'orders/:id', Component: PlanningRoute },
      { path: 'orders/:id/monitor', Component: MonitoringRoute },
      { path: 'journal', Component: JournalRoute },
      // Аналитика полётов: отчёт за период и подробности рейса (ARCHITECTURE §16)
      { path: 'analytics', Component: AnalyticsRoute },
      { path: 'analytics/flights/:id', Component: FlightDetailRoute },
      { path: 'about', Component: AboutRoute },
      { path: '*', Component: NotFound },
    ],
  },
  ...devRoutes,
]

export const router = createBrowserRouter(routes)
