/**
 * Компоненты результатов расчёта (DESIGN §3.1). Принимают `CalculationResult`, условия, выбранный транспорт
 * и обработчики свойствами — стор расчёта не читают. Их переиспользует план рейса (T3E), где источник
 * чисел — `POST /plans/preview`, а ставка простоя не редактируется.
 */
export { ConditionsCard, weatherFactorsSummary, weatherSummary, type ConditionsCardProps } from './ConditionsCard'
export { AssumptionsPanel, CompareTable, DetailsSheet, RisksPanel, type DetailsSheetProps, type DetailsTab } from './DetailsSheet'
export { DroneAdvantageCard, droneAdvantageSummary, totalSavingText, type DroneAdvantageCardProps } from './DroneAdvantageCard'
export { DowntimeCard, type DowntimeCardProps } from './DowntimeCard'
export { CommitNumberField, numberToFieldText, type CommitNumberFieldProps } from './fields/CommitNumberField'
export { checkNumber, RULES, type NumberCheck, type NumberRule } from './fields/rules'
export * from './labels'
export { Prov, provAt } from './Prov'
export { ResultStatus, useDelayedFlag, type ResultState, type ResultStatusProps } from './ResultStatus'
export { RouteCard, type RouteCardProps } from './RouteCard'
export { ScheduleTimeline, scheduleRowsFromResult, type ScheduleRow, type ScheduleTimelineProps } from './ScheduleTimeline'
export { TariffsSheet, type TariffsSheetProps } from './TariffsSheet'
export { TransportCards, type CarRoadState, type TransportCardsProps } from './TransportCards'
