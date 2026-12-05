/**
 * Сообщения о происшествии (ARCHITECTURE §17.5): запросы и кэш.
 *
 * - Первое сообщение сразу создаёт запись «Требует уточнения» (`POST /incidents`) — до обращения к модели.
 * - Разбор моделью — отдельный запрос (`POST /incidents/{id}/process`); сбой модели не теряет сообщение.
 * - Каждая отправка несёт `operation_id`: повтор той же отправки (сеть, двойной клик) не создаёт дубликат.
 * - Если сведений достаточно, сервер сам создаёт открытую заявку — очередь заявок перечитывается.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, type Schema } from '@/api/client'
import { queryKeys } from '@/api/queries'

export type IncidentDetail = Schema<'IncidentDetail'>
export type IncidentSummary = Schema<'IncidentSummary'>
export type IncidentFields = Schema<'IncidentFields'>
export type IncidentFieldsPatch = Schema<'IncidentFieldsPatch'>
export type IncidentFieldSource = NonNullable<IncidentFields['site_id']['source']>

export const incidentKeys = {
  all: ['incidents'] as const,
  open: ['incidents', 'list', 'needs_clarification'] as const,
  item: (id: number) => ['incidents', 'item', id] as const,
  process: ['incidents', 'process'] as const,
}

/** Новый ключ идемпотентности для одной отправки. */
export function newOperationId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function useOpenIncidents() {
  return useQuery({
    queryKey: incidentKeys.open,
    queryFn: ({ signal }) => api.get('/api/incidents', { query: { status: 'needs_clarification' }, signal }),
  })
}

export function useIncident(id: number | null) {
  return useQuery({
    queryKey: incidentKeys.item(id ?? 0),
    queryFn: ({ signal }) => api.get('/api/incidents/{incident_id}', { params: { incident_id: id! }, signal }),
    enabled: id !== null,
  })
}

function store(client: QueryClient, detail: IncidentDetail) {
  client.setQueryData(incidentKeys.item(detail.id), detail)
  void client.invalidateQueries({ queryKey: incidentKeys.open })
  if (detail.request) void client.invalidateQueries({ queryKey: queryKeys.requests })
}

export function useCreateIncident() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (body: { message: string; operation_id: string }) => api.post('/api/incidents', { body }),
    onSuccess: (detail) => store(client, detail),
  })
}

export function useAddIncidentMessage() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: { id: number; message: string; operation_id: string }) =>
      api.post('/api/incidents/{incident_id}/messages', { params: { incident_id: id }, body }),
    onSuccess: (detail) => store(client, detail),
  })
}

export function useProcessIncident() {
  const client = useQueryClient()
  return useMutation({
    mutationKey: incidentKeys.process,
    mutationFn: (id: number) => api.post('/api/incidents/{incident_id}/process', { params: { incident_id: id }, query: {} }),
    onSuccess: (detail) => store(client, detail),
  })
}

export function useUpdateIncidentFields() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, expectedVersion, fields }: { id: number; expectedVersion: number; fields: IncidentFieldsPatch }) =>
      api.patch('/api/incidents/{incident_id}/fields', {
        params: { incident_id: id },
        body: { expected_version: expectedVersion, fields },
      }),
    onSuccess: (detail) => store(client, detail),
  })
}
