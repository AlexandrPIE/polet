/**
 * Запросы раздела «Аналитика полётов» (ARCHITECTURE §16): отчёт за период и подробности рейса.
 * Все показатели, диаграмма и таблица приходят одним ответом — один период по построению.
 * Рейсы планов меняются, пока идёт симуляция, поэтому отчёт перечитывается при каждом открытии.
 */
import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import { queryKeys } from '@/api/queries'

export type AnalyticsReport = Schema<'AnalyticsReport'>
export type AnalyticsSummary = Schema<'AnalyticsSummary'>
export type FlightRow = Schema<'FlightRow'>
export type FlightDetail = Schema<'FlightDetail'>
export type FlightCargo = Schema<'FlightCargo'>
export type FlightEvent = Schema<'FlightEvent'>
export type FlightOutcome = FlightRow['outcome']
export type CargoOutcome = FlightCargo['outcome']
export type EmergencyEffect = Schema<'EmergencyEffect'>

export type OutcomeCount = Schema<'OutcomeCount'>
export type AnalyticsPeriod = Schema<'AnalyticsPeriod'>

export const DEFAULT_DAYS = 30

/** Период отчёта из адреса: последние `days` суток или календарные даты `from`…`to` (YYYY-MM-DD, +09:00). */
export type PeriodQuery = { days: number } | { from: string; to: string }

export function analyticsReportQuery(period: PeriodQuery = { days: DEFAULT_DAYS }) {
  return queryOptions({
    queryKey: queryKeys.analyticsReport(period),
    queryFn: ({ signal }) => api.get('/api/analytics', { query: period, signal }),
    staleTime: 0,
    // При смене периода прежний отчёт остаётся на экране, пока не придёт новый.
    placeholderData: keepPreviousData,
  })
}

export function useAnalyticsReport(period?: PeriodQuery) {
  return useQuery(analyticsReportQuery(period))
}

export function flightQuery(id: string) {
  return queryOptions({
    queryKey: queryKeys.analyticsFlight(id),
    queryFn: ({ signal }) => api.get('/api/analytics/flights/{flight_id}', { params: { flight_id: id }, signal }),
    staleTime: 0,
  })
}

export function useFlight(id: string) {
  return useQuery(flightQuery(id))
}
