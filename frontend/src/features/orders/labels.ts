/**
 * Слова журнала (DESIGN §3.2, §7): состояния плана, короткие названия точек, строки груза.
 * Здесь нет расчётов — только выбор слов и сборка строк из уже отформатированных значений.
 */
import type { Point, Reference } from '@/api/queries'
import { formatMass, NBSP, NO_DATA } from '@/shared/lib/format'
import type { OrderSummary, PlanSummary } from './api'

export type PlanStatus = PlanSummary['status']

export const PLAN_STATUS_TEXT: Record<PlanStatus, string> = {
  confirmed: 'Подтверждён',
  in_progress: 'Выполняется',
  completed: 'Завершён',
  cancelled: 'Отменён',
}

export type DroneRouteRecord = NonNullable<PlanSummary['drone_route']>

/**
 * Маршрут дрона в журнале: выбранный логистом (в обход · напрямую через зону без связи) или единственный.
 */
export function droneRouteText(record: DroneRouteRecord): string {
  if (!record.had_choice) return 'единственный (напрямую)'
  return record.route === 'detour' ? 'в обход зоны без связи' : 'напрямую через зону без связи'
}

/**
 * В журнале — подтверждённые расчёты, черновики (их сохраняют явно) и демо-пример.
 * Рассчитанный, но не подтверждённый расчёт в журнал не попадает.
 */
export function isJournalOrder(order: Pick<OrderSummary, 'status' | 'is_demo'>): boolean {
  return order.status !== 'calculated' || order.is_demo
}

/**
 * Короткое имя точки для строки «База → Площадка „Северная“»: у точки с ролью «база» — «База»,
 * у остальных — название из справочника. Нет точки или справочника — id, а без id — «Нет данных».
 */
export function pointShortName(points: readonly Point[] | undefined, id: string | null | undefined): string {
  if (!id) return NO_DATA
  const p = points?.find((x) => x.id === id)
  if (!p) return id
  return p.role === 'base' ? 'База' : p.name
}

export function routeLine(points: readonly Point[] | undefined, originId: string | null | undefined, destinationId: string | null | undefined): string {
  return `${pointShortName(points, originId)} → ${pointShortName(points, destinationId)}`
}

/** Название транспорта по id из справочника; нет — id. */
export function vehicleName(reference: Reference | undefined, vehicleId: string): string {
  return reference?.vehicles.find((v) => v.id === vehicleId)?.name ?? vehicleId
}

interface CargoRequest {
  id: number
  cargo: { name: string; weight_kg: number }
}

/** «Туда · № 101 · Датчик давления · 4 кг». */
export function forwardLine(r: CargoRequest): string {
  return `Туда · №${NBSP}${r.id} · ${r.cargo.name} · ${formatMass(r.cargo.weight_kg)}`
}

/** «Обратно · № 102 · Пробы нефти · 2 кг» или «Обратно · порожний». */
export function returnLine(r: CargoRequest | null | undefined): string {
  return r ? `Обратно · №${NBSP}${r.id} · ${r.cargo.name} · ${formatMass(r.cargo.weight_kg)}` : 'Обратно · порожний'
}
