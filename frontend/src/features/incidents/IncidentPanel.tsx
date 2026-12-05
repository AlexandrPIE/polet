/**
 * Чат сообщения о происшествии — правая панель очереди (`/incidents/new`, `/incidents/:id`; ARCHITECTURE §17.5).
 *
 * - Первое сообщение сразу сохраняется в очереди со статусом «Требует уточнения» (до ответа модели).
 * - Затем сообщение разбирает DeepSeek; сбой модели показан с причиной, сообщение остаётся, разбор можно повторить.
 * - Извлечённые сведения — с источником: из сообщения, предположение DeepSeek, подтверждено человеком, по правилу.
 *   Человек может исправить любое поле — оно становится «подтверждено».
 * - Когда обязательных сведений достаточно, сервер сам создаёт одну открытую заявку; здесь — её номер и переход
 *   к плану рейса. Неполное происшествие в план не попадает: заявки ещё нет.
 */
import { Send, Siren, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useIsMutating, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { isApiError } from '@/api/client'
import type { Point } from '@/api/queries'
import { useAiStatus } from '@/features/ai/api'
import { CARGO_KIND_TEXT } from '@/features/requests/display'
import { cn } from '@/shared/lib/cn'
import { formatAt } from '@/shared/lib/format'
import {
  Banner,
  Button,
  ButtonLink,
  Card,
  Chip,
  EmptyState,
  Field,
  IconButton,
  NumberField,
  PanelBody,
  PanelFooter,
  PanelHeader,
  PRIORITY_TEXT,
  Select,
  Skeleton,
  TextButton,
  TextField,
  toast,
  Tooltip,
} from '@/shared/ui'
import {
  incidentKeys,
  newOperationId,
  useAddIncidentMessage,
  useCreateIncident,
  useIncident,
  useProcessIncident,
  useUpdateIncidentFields,
  type IncidentDetail,
} from './api'
import { ClarifyComposer } from './ClarifyComposer'
import {
  buildPatch,
  clarifyQuestions,
  FIELD_LABEL,
  FIELD_ORDER,
  fieldValueText,
  formFromFields,
  SOURCE_HINT,
  SOURCE_TEXT,
  type ClarifyContext,
  type IncidentForm,
} from './display'

export interface IncidentPanelProps {
  /** `null` — новое сообщение. */
  incidentId: number | null
  points: readonly Point[] | undefined
  onClose: () => void
}

/** Отправка с ключом идемпотентности: повтор того же текста после ошибки идёт с тем же ключом. */
function useOperation() {
  const last = useRef<{ text: string; id: string } | null>(null)
  return {
    for(text: string): string {
      if (last.current?.text !== text) last.current = { text, id: newOperationId() }
      return last.current.id
    },
    done() {
      last.current = null
    },
  }
}

export function IncidentPanel({ incidentId, points, onClose }: IncidentPanelProps) {
  const navigate = useNavigate()
  const titleId = useId()
  const client = useQueryClient()
  const query = useIncident(incidentId)
  const ai = useAiStatus()
  const create = useCreateIncident()
  const append = useAddIncidentMessage()
  const process = useProcessIncident()
  const processing = useIsMutating({ mutationKey: incidentKeys.process }) > 0
  const op = useOperation()
  const [text, setText] = useState('')
  const [editing, setEditing] = useState(false)
  /** Строка ввода: вопрос по недостающему сведению (по умолчанию) или свободное сообщение. */
  const [freeText, setFreeText] = useState(false)
  const [skipped, setSkipped] = useState<readonly string[]>([])
  const [focusClarify, setFocusClarify] = useState(false)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const detail = incidentId === null ? null : (query.data ?? null)

  // Другое происшествие — уточнение с начала.
  useEffect(() => {
    setFreeText(false)
    setSkipped([])
    setFocusClarify(false)
  }, [incidentId])

  const clarifyCtx = useMemo<ClarifyContext | null>(
    () => (detail ? { fields: detail.fields, points, clockAt: detail.clock.now_at, offsetMin: detail.clock.utc_offset_min } : null),
    [detail, points],
  )
  const questions = useMemo(() => (detail && clarifyCtx ? clarifyQuestions(detail.missing, clarifyCtx) : []), [detail, clarifyCtx])
  const pending = questions.filter((q) => !skipped.includes(q.field))

  // Сообщение сохранено, но ещё не разобрано (перезагрузка во время разбора) — разбираем.
  const autoProcessed = useRef<number | null>(null)
  useEffect(() => {
    if (!detail || detail.processing !== 'pending' || process.isPending) return
    if (autoProcessed.current === detail.id || client.isMutating({ mutationKey: incidentKeys.process }) > 0) return
    autoProcessed.current = detail.id
    process.mutate(detail.id)
  }, [detail, process, client])

  function send(event?: FormEvent) {
    event?.preventDefault()
    const message = text.trim()
    if (!message || create.isPending || append.isPending) return
    const operation_id = op.for(message)
    const onSaved = (saved: IncidentDetail) => {
      op.done()
      setText('')
      setFreeText(false)
      setSkipped([])
      autoProcessed.current = saved.id
      if (incidentId !== saved.id) navigate(`/incidents/${saved.id}`, { replace: incidentId === null })
      process.mutate(saved.id, {
        onSuccess: (after) => {
          if (after.request && !saved.request) toast({ title: `Создана заявка № ${after.request.id}`, tone: 'ok' })
        },
      })
    }
    if (incidentId === null) create.mutate({ message, operation_id }, { onSuccess: onSaved })
    else append.mutate({ id: incidentId, message, operation_id }, { onSuccess: onSaved })
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send()
  }

  const closeButton = (
    <IconButton label="Закрыть, к сводке очереди" onClick={onClose} className="-mt-1 -mr-1">
      <X aria-hidden className="size-5" />
    </IconButton>
  )
  const sendError = create.error ?? append.error
  const sending = create.isPending || append.isPending
  const provider = ai.data
  // Уточнять можно, пока заявки нет, модель не разбирает сообщение и не открыта полная правка сведений.
  const canClarify =
    detail !== null && !detail.request && detail.status === 'needs_clarification' && detail.processing !== 'pending' && !processing && !editing
  const question = canClarify && !freeText ? (pending[0] ?? null) : null
  const backToQuestions = canClarify && (freeText ? pending.length > 0 : skipped.length > 0)

  if (incidentId !== null && !detail) {
    const notFound = isApiError(query.error) && query.error.code === 'not_found'
    return (
      <PanelBody>
        <PanelHeader eyebrow="Сообщение о происшествии" title={`Происшествие № ${incidentId}`} aside={closeButton} />
        {query.isPending ? (
          <div className="grid gap-2" aria-busy>
            <Skeleton className="h-20" rounded="card" />
            <Skeleton className="h-40" rounded="card" />
          </div>
        ) : (
          <EmptyState icon={<Siren aria-hidden className="size-5" />} title={notFound ? 'Происшествие не найдено' : 'Не удалось загрузить'}>
            {isApiError(query.error) ? query.error.message : null}
          </EmptyState>
        )}
      </PanelBody>
    )
  }

  return (
    <>
      <PanelBody aria-labelledby={titleId}>
        <PanelHeader
          titleId={titleId}
          eyebrow="Сообщение о происшествии"
          title={detail ? `Происшествие № ${detail.id}` : 'Новое сообщение'}
          aside={closeButton}
        />

        <p className="text-[12px] leading-4 text-ink-3">
          {provider?.configured ? (
            <>
              Сообщения разбирает модель DeepSeek: текст переписки, список точек и часы сценария отправляются API-провайдеру{' '}
              <b className="font-semibold text-ink-2">{provider.provider_host}</b> ({provider.model}).
            </>
          ) : provider ? (
            <>Модель не настроена — нет настроек: {provider.missing.join(', ')}. Сообщение сохранится в очереди, сведения можно заполнить вручную.</>
          ) : (
            'Сообщение сохранится в очереди со статусом «Требует уточнения» сразу после отправки.'
          )}
        </p>

        {detail ? <StatusBlock detail={detail} onRetry={() => process.mutate(detail.id)} retrying={processing} /> : null}
        {process.isError ? (
          <Banner tone="fail" role="alert" title="Разбор не запущен">
            <span className="grid justify-items-start gap-2">
              {isApiError(process.error) ? process.error.message : 'Нет связи с сервером'}. Сообщение сохранено.
              <Button size="m" onClick={() => detail && process.mutate(detail.id)}>
                Повторить
              </Button>
            </span>
          </Banner>
        ) : null}

        {detail ? <Messages detail={detail} processing={processing} /> : <NewHint />}

        {detail ? (
          editing ? (
            <FieldsEditor detail={detail} points={points} onDone={() => setEditing(false)} />
          ) : (
            <FieldsView detail={detail} points={points} onEdit={() => setEditing(true)} />
          )
        ) : null}
      </PanelBody>

      <PanelFooter className="border-t border-sep">
        {question && detail && clarifyCtx ? (
          <ClarifyComposer
            key={`${question.field}-${detail.version}`}
            detail={detail}
            question={question}
            remaining={pending.length}
            ctx={clarifyCtx}
            autoFocus={focusClarify}
            onAnswered={() => setFocusClarify(true)}
            onSkip={() => {
              setFocusClarify(true)
              setSkipped((list) => [...list, question.field])
            }}
            onFreeText={() => {
              setFreeText(true)
              requestAnimationFrame(() => textRef.current?.focus())
            }}
          />
        ) : (
          <form onSubmit={send} className="grid gap-2">
            {backToQuestions ? (
              <div className="flex items-center justify-between gap-2 text-[12px] leading-4 text-ink-3">
                <span>{freeText ? `Осталось уточнить: ${pending.length}` : `Пропущено: ${skipped.length} — заявка появится, когда сведений хватит`}</span>
                <TextButton
                  onClick={() => {
                    setFreeText(false)
                    setSkipped([])
                    setFocusClarify(true)
                  }}
                >
                  К вопросам
                </TextButton>
              </div>
            ) : null}
            <label className="grid gap-1">
              <span className="type-label">
                {detail ? (detail.status === 'converted' ? 'Дополнить (заявка уже создана и не изменится)' : 'Ответ или уточнение') : 'Что случилось'}
              </span>
              <textarea
                ref={textRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKeyDown}
                rows={3}
                maxLength={2000}
                placeholder={detail ? 'Например: 18 кг, можно частями, с базы…' : 'Например: на Северной встал насос, нужна муфта к 14:00…'}
                className="min-h-[72px] w-full resize-y rounded-field border border-field-line bg-field px-[11px] py-2 text-[14px] leading-5 text-ink outline-none placeholder:text-ink-4 focus:border-blue focus:shadow-[0_0_0_3px_var(--blue-ring)]"
              />
            </label>
            {sendError ? (
              <p role="alert" className="text-[12px] leading-4 font-[550] text-fail">
                {isApiError(sendError) ? sendError.message : 'Не удалось отправить'}. Текст остался в поле — отправьте ещё раз.
              </p>
            ) : null}
            <Button type="submit" variant="primary" block loading={sending} disabled={!text.trim()} icon={<Send aria-hidden className="size-4" />}>
              Отправить
            </Button>
            <p className="text-center text-[11px] leading-4 text-ink-3">Ctrl (⌘) + Enter — отправить</p>
          </form>
        )}
      </PanelFooter>
    </>
  )
}

function NewHint() {
  return (
    <Card className="gap-1.5">
      <h3 className="type-section text-ink">Опишите происшествие своими словами</h3>
      <p className="text-[13px] leading-[18px] text-ink-2">
        Что сломалось, где, какая деталь или груз нужны, откуда, общий вес и можно ли везти частями, к какому времени, есть ли простой.
        Чего не хватает — модель спросит. Сообщение попадёт в очередь сразу.
      </p>
    </Card>
  )
}

function StatusBlock({ detail, onRetry, retrying }: { detail: IncidentDetail; onRetry: () => void; retrying: boolean }) {
  if (detail.request) {
    const requestId = detail.request.id
    return (
      <Banner tone="ok" role="status" title={`Создана открытая заявка № ${requestId}`}>
        <span className="grid gap-2">
          Сведения из чата перенесены в заявку. Новые сообщения в этом чате её не меняют.
          <span className="flex flex-wrap gap-2">
            <ButtonLink variant="primary" size="m" to={`/requests/${requestId}/plan`}>
              Спланировать рейс
            </ButtonLink>
            <ButtonLink size="m" to={`/requests/${requestId}`}>
              Открыть заявку
            </ButtonLink>
          </span>
        </span>
      </Banner>
    )
  }
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone="risk">Требует уточнения</Chip>
        <span className="text-[12px] leading-4 text-ink-3">
          {detail.missing_count ? `не хватает сведений: ${detail.missing_count}` : 'сведений достаточно'} · в план не попадёт, пока нет заявки
        </span>
      </div>
      {detail.processing === 'failed' && detail.last_error ? (
        <Banner tone="fail" role="alert" title="Модель не разобрала сообщение">
          <span className="grid justify-items-start gap-2">
            {detail.last_error.message} Сообщение сохранено; сведения можно заполнить вручную.
            <Button size="m" onClick={onRetry} loading={retrying}>
              Повторить разбор
            </Button>
          </span>
        </Banner>
      ) : null}
      {detail.processing === 'pending' && !retrying ? (
        <Banner tone="info" role="status">
          <span className="grid justify-items-start gap-2">
            Сообщение сохранено и ждёт разбора моделью.
            <Button size="m" onClick={onRetry}>
              Разобрать
            </Button>
          </span>
        </Banner>
      ) : null}
    </div>
  )
}

function Messages({ detail, processing }: { detail: IncidentDetail; processing: boolean }) {
  const endRef = useRef<HTMLLIElement>(null)
  const count = detail.messages.length
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [count, processing])
  return (
    <section aria-label="Переписка" className="grid gap-1.5">
      <ol aria-live="polite" className="grid gap-1.5">
        {detail.messages.map((m) => (
          <li
            key={m.id}
            className={cn(
              'grid max-w-[92%] gap-0.5 rounded-[12px] px-3 py-2 text-[13px] leading-[18px]',
              m.role === 'user' && 'justify-self-end bg-blue-soft text-ink',
              m.role === 'assistant' && 'justify-self-start border border-sep bg-glass-strong text-ink',
              m.role === 'system' && 'justify-self-center bg-track text-[12px] text-ink-2',
            )}
          >
            <span className="text-[11px] leading-4 text-ink-3">
              {m.role === 'user' ? 'Вы' : m.role === 'assistant' ? 'DeepSeek' : 'Pilot'} ·{' '}
              <time dateTime={m.created_at} title="Когда отправлено (настенные часы, UTC+9); часы сценария стоят">
                {formatAt(m.created_at)}
              </time>
            </span>
            <span className="whitespace-pre-line">{m.text}</span>
          </li>
        ))}
        {processing ? (
          <li className="grid justify-self-start gap-0.5 rounded-[12px] border border-sep bg-glass-strong px-3 py-2" aria-busy>
            <span className="text-[11px] leading-4 text-ink-3">DeepSeek разбирает сообщение</span>
            <TypingDots />
          </li>
        ) : null}
        <li ref={endRef} aria-hidden className="h-0" />
      </ol>
    </section>
  )
}

/** Три прыгающие точки: модель думает. При prefers-reduced-motion анимация гаснет, точки остаются. */
function TypingDots() {
  return (
    <span aria-hidden className="flex h-5 items-center gap-1.5">
      {[0, 160, 320].map((delay) => (
        <span
          key={delay}
          className="size-2 rounded-full bg-blue animate-[polet-typing-dot_1.2s_ease-in-out_infinite]"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  )
}

const SOURCE_TONE: Record<string, string> = {
  user_message: 'border-solid border-ink-3 text-ink-2',
  model_suggestion: 'border-dashed border-risk text-risk',
  human_confirmed: 'border-solid border-ok text-ok',
  derived: 'border-dotted border-ink-3 text-ink-3',
}

function FieldsView({ detail, points, onEdit }: { detail: IncidentDetail; points: readonly Point[] | undefined; onEdit: () => void }) {
  // Только распознанные поля; о недостающих спрашивает строка ввода.
  const known = FIELD_ORDER.filter((k) => {
    const v = detail.fields[k].value
    return v !== null && v !== undefined && v !== ''
  })
  return (
    <Card as="section" aria-label="Распознанные сведения" className="gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-section text-ink">
          Распознано{known.length ? <span className="font-normal text-ink-3"> · {known.length}</span> : null}
        </h3>
        {detail.status === 'needs_clarification' ? (
          <TextButton onClick={onEdit} className="-my-2">
            Исправить
          </TextButton>
        ) : null}
      </div>
      {known.length ? (
        <dl className="grid gap-1">
          {known.map((key) => {
            const f = detail.fields[key]
            const assumed = (key === 'ready_at' || key === 'deadline_at') && detail.fields[key].assumed_date
            const hint = [f.source ? SOURCE_HINT[f.source] : null, f.evidence ? `«${f.evidence}»` : null, f.note].filter(Boolean).join(' · ')
            return (
              <div key={key} className="grid grid-cols-[minmax(0,38%)_1fr] items-baseline gap-2">
                <dt className="text-[12px] leading-4 text-ink-3">{FIELD_LABEL[key]}</dt>
                <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  <span className="text-[13px] leading-[18px] text-ink">{fieldValueText(detail.fields, key, points)}</span>
                  {f.source ? (
                    <Tooltip content={hint}>
                      <span
                        tabIndex={0}
                        className={cn('rounded-pill border px-1 text-[10.5px] leading-[14px] whitespace-nowrap', SOURCE_TONE[f.source])}
                      >
                        {SOURCE_TEXT[f.source]}
                      </span>
                    </Tooltip>
                  ) : null}
                  {assumed ? <span className="w-full text-[11px] leading-4 text-risk">дата принята по часам сценария — проверьте</span> : null}
                </dd>
              </div>
            )
          })}
        </dl>
      ) : (
        <p className="text-[12px] leading-4 text-ink-3">Пока ничего не распознано.</p>
      )}
      {detail.part_suggestions.length ? (
        <p className="border-t border-sep pt-1.5 text-[11px] leading-4 text-ink-3">
          Возможные детали (предположение DeepSeek, не подтверждено): {detail.part_suggestions.join(', ')}
        </p>
      ) : null}
    </Card>
  )
}

const YES_NO = [
  { value: 'yes', label: 'Да' },
  { value: 'no', label: 'Нет' },
] as const

function FieldsEditor({ detail, points, onDone }: { detail: IncidentDetail; points: readonly Point[] | undefined; onDone: () => void }) {
  const update = useUpdateIncidentFields()
  const [form, setForm] = useState<IncidentForm>(() => formFromFields(detail.fields))
  const [errors, setErrors] = useState<Partial<Record<keyof IncidentForm, string>>>({})
  const set = <K extends keyof IncidentForm>(k: K, v: IncidentForm[K]) => setForm((f) => ({ ...f, [k]: v }))
  const pointOptions = (points ?? []).map((p) => ({ value: p.id, label: p.name }))

  function submit(e: FormEvent) {
    e.preventDefault()
    const built = buildPatch(form, detail.fields, detail.clock.utc_offset_min)
    if (!built.ok) {
      setErrors(built.errors)
      return
    }
    setErrors({})
    if (!Object.keys(built.patch).length) {
      onDone()
      return
    }
    update.mutate(
      { id: detail.id, expectedVersion: detail.version, fields: built.patch },
      {
        onSuccess: (after) => {
          onDone()
          if (after.request) toast({ title: `Создана заявка № ${after.request.id}`, tone: 'ok' })
          else toast({ title: 'Сведения подтверждены' })
        },
      },
    )
  }

  const conflict = isApiError(update.error) && update.error.code === 'version_conflict'
  return (
    <Card as="form" onSubmit={submit} aria-label="Исправление сведений" className="gap-2.5">
      <h3 className="type-section text-ink">Исправить сведения</h3>
      <p className="text-[12px] leading-4 text-ink-3">
        Изменённые поля получат отметку «Подтверждено». Время — по часам сценария ({detail.clock.utc_offset_min === 540 ? 'UTC+9' : 'смещение сценария'}).
      </p>
      <Field label={FIELD_LABEL.what_happened}>
        <TextField value={form.what_happened} onChange={(e) => set('what_happened', e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={FIELD_LABEL.site_id}>
          <Select options={pointOptions} value={form.site_id || undefined} onValueChange={(v) => set('site_id', v)} placeholder="Не выбрано" />
        </Field>
        <Field label={FIELD_LABEL.origin_id}>
          <Select options={pointOptions} value={form.origin_id || undefined} onValueChange={(v) => set('origin_id', v)} placeholder="Не выбрано" />
        </Field>
      </div>
      <Field label={FIELD_LABEL.cargo_name}>
        <TextField value={form.cargo_name} maxLength={120} onChange={(e) => set('cargo_name', e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={FIELD_LABEL.cargo_kind}>
          <Select
            options={Object.entries(CARGO_KIND_TEXT).map(([value, label]) => ({ value, label }))}
            value={form.cargo_kind || undefined}
            onValueChange={(v) => set('cargo_kind', v)}
            placeholder="Не выбрано"
          />
        </Field>
        <Field label={FIELD_LABEL.priority}>
          <Select
            options={Object.entries(PRIORITY_TEXT).map(([value, label]) => ({ value, label }))}
            value={form.priority || undefined}
            onValueChange={(v) => set('priority', v)}
            placeholder="Не выбрано"
          />
        </Field>
        <Field label={FIELD_LABEL.weight_kg} error={errors.weight_kg}>
          <NumberField unit="кг" value={form.weight_kg} onChange={(e) => set('weight_kg', e.target.value)} />
        </Field>
        <Field label={FIELD_LABEL.divisible}>
          <Select options={YES_NO} value={form.divisible || undefined} onValueChange={(v) => set('divisible', v)} placeholder="Не выбрано" />
        </Field>
        <Field label={FIELD_LABEL.causes_downtime}>
          <Select options={YES_NO} value={form.causes_downtime || undefined} onValueChange={(v) => set('causes_downtime', v)} placeholder="Не выбрано" />
        </Field>
      </div>
      <Field label={FIELD_LABEL.downtime_rate_rub_per_min} error={errors.downtime_rate_rub_per_min}>
        <NumberField unit="₽ за минуту" value={form.downtime_rate_rub_per_min} onChange={(e) => set('downtime_rate_rub_per_min', e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={`${FIELD_LABEL.ready_at}: дата`}>
          <TextField inputMode="numeric" placeholder="ГГГГ-ММ-ДД" value={form.ready_date} onChange={(e) => set('ready_date', e.target.value)} />
        </Field>
        <Field label="время" error={errors.ready_time}>
          <TextField
            aria-label={`${FIELD_LABEL.ready_at}: время`}
            inputMode="numeric"
            placeholder="ЧЧ:ММ"
            value={form.ready_time}
            onChange={(e) => set('ready_time', e.target.value)}
          />
        </Field>
        <Field label={`${FIELD_LABEL.deadline_at}: дата`}>
          <TextField inputMode="numeric" placeholder="ГГГГ-ММ-ДД" value={form.deadline_date} onChange={(e) => set('deadline_date', e.target.value)} />
        </Field>
        <Field label="время" error={errors.deadline_time}>
          <TextField
            aria-label={`${FIELD_LABEL.deadline_at}: время`}
            inputMode="numeric"
            placeholder="ЧЧ:ММ"
            value={form.deadline_time}
            onChange={(e) => set('deadline_time', e.target.value)}
          />
        </Field>
      </div>
      <Field label={FIELD_LABEL.return_cargo} hint="Справочно — обратную заявку не создаёт">
        <TextField value={form.return_cargo} onChange={(e) => set('return_cargo', e.target.value)} />
      </Field>
      {update.isError ? (
        <p role="alert" className="text-[12px] leading-4 font-[550] text-fail">
          {conflict ? 'Сведения изменились, пока вы редактировали. Закройте форму и проверьте ещё раз.' : isApiError(update.error) ? update.error.message : 'Не удалось сохранить'}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" loading={update.isPending}>
          Подтвердить
        </Button>
        <Button type="button" onClick={onDone}>
          Отмена
        </Button>
      </div>
    </Card>
  )
}
