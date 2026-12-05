/**
 * Маршруты (ARCHITECTURE §13.1). AppShell — корневой layout: карта и панели живут в нём,
 * дочерние маршруты отдают содержимое слотов.
 */
import { createBrowserRouter, type RouteObject } from 'react-router'
import { AboutRoute } from '@/features/about/AboutRoute'
import { MonitoringRoute } from '@/features/monitoring/MonitoringRoute'
import { JournalRoute } from '@/features/orders/JournalRoute'
import { PlanningRoute } from '@/features/planning/PlanningRoute'
import { PlanPreviewRoute } from '@/features/plans/PlanPreviewRoute'
import { PlanRoute } from '@/features/plans/PlanRoute'
import { QueueRoute } from '@/features/requests/QueueRoute'
import { ScenariosRoute } from '@/features/scenarios/ScenariosRoute'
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
      // Планирование, вкладка «Заявки»: очередь и выбранная заявка
      { index: true, Component: QueueRoute },
      { path: 'requests/:id', Component: QueueRoute },
      // План рейса: предпросмотр, подтверждённый план, мониторинг плана
      { path: 'requests/:id/plan', Component: PlanPreviewRoute },
      { path: 'plans/:id', Component: PlanRoute },
      { path: 'plans/:id/monitor', Component: MonitoringRoute },
      // Планирование, вкладка «Расчёт»: свободный расчёт
      { path: 'calc', Component: PlanningRoute },
      { path: 'orders/:id', Component: PlanningRoute },
      { path: 'orders/:id/compare', Component: ScenariosRoute },
      { path: 'orders/:id/monitor', Component: MonitoringRoute },
      { path: 'journal', Component: JournalRoute },
      { path: 'about', Component: AboutRoute },
      { path: '*', Component: NotFound },
    ],
  },
  ...devRoutes,
]

export const router = createBrowserRouter(routes)
