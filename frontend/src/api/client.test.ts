import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, NETWORK_ERROR_MESSAGE, api, buildUrl, isAbortError, parseErrorBody, request } from './client'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('buildUrl', () => {
  it('подставляет параметры пути и пропускает пустые параметры запроса', () => {
    expect(buildUrl('/api/orders/{order_id}/calculate', { order_id: 'a b' })).toBe('/api/orders/a%20b/calculate')
    expect(buildUrl('/api/routes/road', undefined, { origin_id: 'base', destination_id: 'pad-north', refresh: undefined })).toBe(
      '/api/routes/road?origin_id=base&destination_id=pad-north',
    )
  })
  it('без параметра пути — ошибка разработчика', () => {
    expect(() => buildUrl('/api/orders/{order_id}')).toThrow(/order_id/)
  })
})

describe('parseErrorBody — единый формат ошибок §12', () => {
  it('validation_error с путями полей', () => {
    const e = parseErrorBody(422, {
      error: {
        code: 'validation_error',
        message: 'Проверьте введённые данные',
        fields: [{ path: 'forward.weight_kg', message: 'Вес должен быть больше нуля' }],
      },
    })
    expect(e).toBeInstanceOf(ApiError)
    expect(e.code).toBe('validation_error')
    expect(e.status).toBe(422)
    expect(e.message).toBe('Проверьте введённые данные')
    expect(e.fieldErrors()).toEqual({ 'forward.weight_kg': 'Вес должен быть больше нуля' })
  })
  it('коды заявок и планов (409) сохраняются, а не сводятся к conflict', () => {
    const e = parseErrorBody(409, { error: { code: 'version_conflict', message: 'Заявка № 103 изменена', fields: [] } })
    expect(e.code).toBe('version_conflict')
    expect(parseErrorBody(409, { error: { code: 'request_unavailable', message: 'Сначала отмените план № 1' } }).code).toBe(
      'request_unavailable',
    )
  })
  it('неизвестный код — по статусу; мусор — «неожиданный ответ»', () => {
    expect(parseErrorBody(409, { error: { code: 'whatever', message: 'Нельзя' } }).code).toBe('conflict')
    const bad = parseErrorBody(418, 'teapot')
    expect(bad.code).toBe('bad_response')
    expect(bad.message).toContain('418')
  })
})

describe('request', () => {
  it('успешный JSON', async () => {
    const fetchMock = vi.fn(async () => json(200, { status: 'ok' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(api.get('/api/health')).resolves.toEqual({ status: 'ok' })
    expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }))
  })

  it('тело запроса уходит JSON-ом', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(201, { id: '1' }))
    vi.stubGlobal('fetch', fetchMock)
    await request('POST', '/api/orders', { body: { title: 'Датчики' } })
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.body).toBe('{"title":"Датчики"}')
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' })
  })

  it('PATCH с телом', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { id: 103 }))
    vi.stubGlobal('fetch', fetchMock)
    await api.patch('/api/requests/{request_id}', { params: { request_id: 103 }, body: { expected_version: 2, reason: null } })
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('/api/requests/103')
    expect(init?.method).toBe('PATCH')
    expect(init?.body).toBe('{"expected_version":2,"reason":null}')
  })

  it('ошибка сервера → ApiError с полями', async () => {
    vi.stubGlobal('fetch', async () => json(404, { error: { code: 'not_found', message: 'Заявка не найдена', fields: [] } }))
    const err = await request('GET', '/api/orders/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('not_found')
  })

  it('сеть недоступна или прокси отвечает 502 без тела → «Нет связи с сервером расчётов»', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(request('GET', '/api/health')).rejects.toMatchObject({ code: 'network', message: NETWORK_ERROR_MESSAGE })
    vi.stubGlobal('fetch', async () => new Response('', { status: 502 }))
    await expect(request('GET', '/api/health')).rejects.toMatchObject({ code: 'network' })
  })

  it('отмена через AbortSignal пробрасывается как AbortError, а не ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      (_url: string, init?: RequestInit) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    )
    const ctrl = new AbortController()
    const p = request('GET', '/api/reference', { signal: ctrl.signal })
    ctrl.abort()
    const err = await p.catch((e: unknown) => e)
    expect(isAbortError(err)).toBe(true)
    expect(err).not.toBeInstanceOf(ApiError)
  })
})
