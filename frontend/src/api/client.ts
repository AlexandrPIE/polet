/**
 * Обёртка над fetch для API Polet (ARCHITECTURE §12).
 *
 * - Пути и типы — из сгенерированного `schema.d.ts` (`npm run gen:api`).
 * - Ошибки приводятся к `ApiError` с полями единого формата
 *   `{ error: { code, message, fields: [{ path, message }] } }`; сообщения — по-русски.
 * - `signal` (AbortSignal) пробрасывается в fetch; отмена НЕ превращается в ApiError —
 *   отличайте её через `isAbortError` (TanStack Query делает это сам).
 * - Базовый адрес — `/api`: в разработке Vite проксирует его на http://localhost:8000.
 */
import type { components, paths } from './schema'

export type Schemas = components['schemas']
/** Тип модели из контракта: `Schema<'CalculationResult'>`. */
export type Schema<K extends keyof Schemas> = Schemas[K]

export type ApiErrorCode = Schemas['ErrorBody']['code']
export type ApiErrorField = Schemas['ErrorField']

/** Коды, которые возникают на стороне клиента, без ответа сервера. */
export type ClientErrorCode = 'network' | 'bad_response'

export const NETWORK_ERROR_MESSAGE = 'Нет связи с сервером расчётов'

export class ApiError extends Error {
  readonly status: number
  readonly code: ApiErrorCode | ClientErrorCode
  readonly fields: ApiErrorField[]

  constructor(init: { status: number; code: ApiErrorCode | ClientErrorCode; message: string; fields?: ApiErrorField[] }) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.fields = init.fields ?? []
  }

  /** Ошибки по путям полей: `{ 'forward.weight_kg': 'Вес должен быть больше нуля' }`. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const f of this.fields) if (!(f.path in out)) out[f.path] = f.message
    return out
  }

  get isNetwork(): boolean {
    return this.code === 'network'
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

// ── Разбор ответа ────────────────────────────────────────────────────────

/** Все коды единого формата, включая коды заявок и планов (HTTP 409, ARCHITECTURE §12, §15.6). */
const API_ERROR_CODES: readonly string[] = [
  'validation_error',
  'not_found',
  'conflict',
  'upstream_unavailable',
  'not_implemented',
  'internal',
  'version_conflict',
  'request_unavailable',
  'stale_preview',
  'idempotency_conflict',
  'lateness_not_accepted',
  'plan_not_confirmable',
  'plan_already_started',
] satisfies readonly ApiErrorCode[]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Превращает тело ответа с ошибкой в ApiError. Не бросает. */
export function parseErrorBody(status: number, body: unknown): ApiError {
  const err = isRecord(body) && isRecord(body.error) ? body.error : null
  if (err && typeof err.message === 'string') {
    const code = typeof err.code === 'string' && API_ERROR_CODES.includes(err.code) ? (err.code as ApiErrorCode) : fallbackCode(status)
    const fields = Array.isArray(err.fields)
      ? err.fields.filter(
          (f): f is ApiErrorField => isRecord(f) && typeof f.path === 'string' && typeof f.message === 'string',
        )
      : []
    return new ApiError({ status, code, message: err.message, fields })
  }
  return new ApiError({
    status,
    code: status >= 400 ? fallbackCode(status) : 'bad_response',
    message: `Сервер вернул неожиданный ответ (код ${status})`,
  })
}

function fallbackCode(status: number): ApiErrorCode | ClientErrorCode {
  switch (status) {
    case 404:
      return 'not_found'
    case 409:
      return 'conflict'
    case 422:
      return 'validation_error'
    case 501:
      return 'not_implemented'
    case 502:
    case 503:
    case 504:
      return 'upstream_unavailable'
    default:
      return status >= 500 ? 'internal' : 'bad_response'
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

// ── Типы по контракту ────────────────────────────────────────────────────

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete'
type SuccessStatus = 200 | 201 | 202 | 204

/** Пути, у которых есть данный метод. */
export type PathsWith<M extends HttpMethod> = {
  [P in keyof paths]: paths[P][M] extends undefined | never ? never : P
}[keyof paths]

type Operation<P extends keyof paths, M extends HttpMethod> = NonNullable<paths[P][M]>

type JsonContent<R> = R extends { content: { 'application/json': infer T } } ? T : undefined

/** Тело успешного ответа операции. */
export type ResponseOf<O> = O extends { responses: infer R }
  ? { [C in keyof R & SuccessStatus]: JsonContent<R[C]> }[keyof R & SuccessStatus]
  : never

type ParamsPart<O> = O extends { parameters: { path: infer PP } } ? ([PP] extends [never | undefined] ? {} : { params: PP }) : {}
type QueryPart<O> = O extends { parameters: { query?: infer Q } }
  ? [Q] extends [never | undefined]
    ? {}
    : undefined extends Q
      ? { query?: Q }
      : { query: Q }
  : {}
type BodyPart<O> = O extends { requestBody: { content: { 'application/json': infer B } } }
  ? { body: B }
  : O extends { requestBody?: { content: { 'application/json': infer B } } }
    ? { body?: B }
    : {}

export type RequestOptions<O> = ParamsPart<O> & QueryPart<O> & BodyPart<O> & { signal?: AbortSignal }

// ── Запрос ───────────────────────────────────────────────────────────────

export const API_BASE = ''

type Primitive = string | number | boolean | null | undefined

/** Подставляет `{order_id}` и собирает строку запроса (null и undefined пропускаются). */
export function buildUrl(path: string, params?: Record<string, Primitive>, query?: Record<string, Primitive | Primitive[]>): string {
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params?.[name]
    if (v === undefined || v === null) throw new Error(`Не задан параметр пути «${name}» для ${path}`)
    return encodeURIComponent(String(v))
  })
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(query ?? {})) {
    for (const item of Array.isArray(v) ? v : [v]) if (item !== undefined && item !== null) search.append(k, String(item))
  }
  const qs = search.toString()
  return API_BASE + filled + (qs ? `?${qs}` : '')
}

interface RawOptions {
  params?: Record<string, Primitive>
  query?: Record<string, Primitive | Primitive[]>
  body?: unknown
  signal?: AbortSignal
}

/** Нетипизированный запрос — для путей вне схемы. Обычно используйте `api.get/post/put/patch/delete`. */
export async function request<T>(method: Uppercase<HttpMethod>, path: string, options: RawOptions = {}): Promise<T> {
  const url = buildUrl(path, options.params, options.query)
  const init: RequestInit = { method, headers: { Accept: 'application/json' }, signal: options.signal }
  if (options.body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' }
    init.body = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw error
    throw new ApiError({ status: 0, code: 'network', message: NETWORK_ERROR_MESSAGE })
  }

  const body = await readJson(response)
  if (!response.ok) {
    // Backend всегда отвечает в едином формате. 5xx без него — это прокси Vite,
    // когда backend не запущен или недоступен.
    if (response.status >= 500 && !(isRecord(body) && isRecord(body.error))) {
      throw new ApiError({ status: response.status, code: 'network', message: NETWORK_ERROR_MESSAGE })
    }
    throw parseErrorBody(response.status, body)
  }
  return body as T
}

function typed<M extends HttpMethod>(method: M) {
  return <P extends PathsWith<M>>(
    path: P,
    ...[options]: {} extends RequestOptions<Operation<P, M>>
      ? [options?: RequestOptions<Operation<P, M>>]
      : [options: RequestOptions<Operation<P, M>>]
  ): Promise<ResponseOf<Operation<P, M>>> =>
    request(method.toUpperCase() as Uppercase<M>, path as string, (options ?? {}) as RawOptions)
}

/**
 * Типизированный клиент:
 *   api.get('/api/reference', { signal })
 *   api.get('/api/routes/air', { query: { origin_id, destination_id }, signal })
 *   api.post('/api/orders/{order_id}/calculate', { params: { order_id: id } })
 *   api.patch('/api/requests/{request_id}', { params: { request_id: 101 }, body: { expected_version: 1, … } })
 */
export const api = {
  get: typed('get'),
  post: typed('post'),
  put: typed('put'),
  patch: typed('patch'),
  delete: typed('delete'),
}
