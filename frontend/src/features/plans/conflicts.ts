/**
 * Ошибки предпросмотра и подтверждения плана → понятная плашка с одним действием
 * (ARCHITECTURE §15.6, DESIGN §3.7, §7 «Конфликт версий или брони»). Чистая функция, без React.
 *
 * | Код | Что видит оператор | Действие |
 * |---|---|---|
 * | `stale_preview` | «Расчёт устарел» | «Пересчитать» — перечитать предпросмотр |
 * | `version_conflict` | «Заявку изменили» | «Обновить» — перечитать заявку, кандидатов и предпросмотр, выбор сохранить |
 * | `request_unavailable` (обратная) | сообщение сервера с номером заявки | выбор → «Порожний возврат», «Обновить кандидатов» |
 * | `request_unavailable` (прямая) | сообщение сервера | «Обновить» — перечитать прямую заявку |
 * | `lateness_not_accepted` | — | открыть диалог согласия на опоздание |
 * | `plan_not_confirmable` | причина сервера | — |
 * | 422 своего груза | ошибки у полей формы «Свой груз» | фокус на первое ошибочное поле |
 * | нет связи | «Нет связи с сервером расчётов» | «Повторить» с тем же ключом |
 */
import { isApiError } from '@/api/client'
import { MANUAL_RETURN_ERROR_PREFIX, mapServerFieldErrors, type FormErrors } from '@/features/requests/form'

export type PlanErrorAction =
  | { kind: 'stale'; title: string; message: string; actionLabel: string }
  | { kind: 'version'; title: string; message: string; actionLabel: string }
  | { kind: 'unavailable'; target: 'forward' | 'return'; requestId: number | null; title: string; message: string; actionLabel: string }
  | { kind: 'lateness'; message: string }
  | { kind: 'not_confirmable'; title: string; message: string }
  | { kind: 'idempotency'; title: string; message: string }
  | { kind: 'manual_fields'; errors: FormErrors; other: string[] }
  | { kind: 'network'; title: string; message: string; actionLabel: string }
  | { kind: 'other'; title: string; message: string }

/** Номер заявки из сообщения сервера: «Заявка № 102 уже назначена…» → 102. */
export function requestIdFromMessage(message: string): number | null {
  const m = /№\s*(\d+)/.exec(message)
  return m ? Number(m[1]) : null
}

function errorPaths(fields: readonly { path: string }[]): string[] {
  return fields.map((f) => f.path.replace(/^body\./, ''))
}

/** Ошибка запроса → действие интерфейса. */
export function classifyPlanError(error: unknown): PlanErrorAction {
  if (!isApiError(error)) {
    return { kind: 'other', title: 'Не удалось выполнить запрос', message: error instanceof Error ? error.message : '' }
  }
  const message = error.message
  switch (error.code) {
    case 'network':
      return { kind: 'network', title: 'Нет связи с сервером расчётов', message: 'Выбор сохранён — повторите, когда связь вернётся.', actionLabel: 'Повторить' }
    case 'stale_preview':
      return { kind: 'stale', title: 'Расчёт устарел', message: 'Данные изменились после расчёта. Пересчитайте план и подтвердите ещё раз.', actionLabel: 'Пересчитать' }
    case 'version_conflict':
      return { kind: 'version', title: 'Заявку изменили', message: 'Её изменили в другой вкладке. Обновите данные — выбор сохранится, если он ещё возможен.', actionLabel: 'Обновить' }
    case 'request_unavailable': {
      const paths = errorPaths(error.fields)
      const target = paths.some((p) => p === 'return_choice' || p.startsWith('return_choice.')) ? 'return' : 'forward'
      return {
        kind: 'unavailable',
        target,
        requestId: requestIdFromMessage(message),
        title: target === 'return' ? 'Обратная заявка недоступна' : 'Заявка недоступна',
        message,
        actionLabel: target === 'return' ? 'Обновить кандидатов' : 'Обновить',
      }
    }
    case 'lateness_not_accepted':
      return { kind: 'lateness', message }
    case 'plan_not_confirmable':
      return { kind: 'not_confirmable', title: 'План нельзя подтвердить', message }
    case 'idempotency_conflict':
      return { kind: 'idempotency', title: 'Повтор с другим содержимым', message: `${message} Измените выбор или пересчитайте план.` }
    case 'validation_error': {
      const mapped = mapServerFieldErrors(error.fields, MANUAL_RETURN_ERROR_PREFIX)
      if (Object.keys(mapped.errors).length > 0) return { kind: 'manual_fields', errors: mapped.errors, other: mapped.other }
      const details = error.fields.map((f) => f.message)
      return { kind: 'other', title: 'Проверьте данные', message: details.length ? details.slice(0, 3).join('; ') : message }
    }
    default:
      return { kind: 'other', title: 'Не удалось выполнить запрос', message }
  }
}
