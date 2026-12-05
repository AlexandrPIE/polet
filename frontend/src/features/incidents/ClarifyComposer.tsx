/**
 * Строка ввода в режиме уточнения: один вопрос о недостающем сведении за раз, с готовыми вариантами
 * (как вопросы с вариантами в чатах с моделью). Ответ уходит на сервер как исправление человека
 * (`PATCH /incidents/{id}/fields`) — без нового запроса к модели. Свободный ответ — «Ответить сообщением».
 */
import { ArrowRight, MessageSquareText } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { isApiError } from '@/api/client'
import { cn } from '@/shared/lib/cn'
import { Button, NumberField, TextButton, TextField, toast } from '@/shared/ui'
import { useUpdateIncidentFields, type IncidentDetail } from './api'
import { clarifyAnswer, type ClarifyContext, type ClarifyQuestion } from './display'

export interface ClarifyComposerProps {
  detail: IncidentDetail
  question: ClarifyQuestion
  /** Сколько вопросов осталось, включая этот. */
  remaining: number
  ctx: ClarifyContext
  /** Поставить фокус на первый вариант или поле (после ответа на предыдущий вопрос). */
  autoFocus: boolean
  onAnswered: () => void
  onSkip: () => void
  onFreeText: () => void
}

const SERVER_REASON_NOISE = new Set(['Не указано', 'Не определён'])

export function ClarifyComposer({ detail, question, remaining, ctx, autoFocus, onAnswered, onSkip, onFreeText }: ClarifyComposerProps) {
  const update = useUpdateIncidentFields()
  const [text, setText] = useState(question.initial)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (!autoFocus) return
    rootRef.current?.querySelector<HTMLElement>('[data-clarify-first]')?.focus()
  }, [autoFocus])

  function answer(raw: string) {
    if (update.isPending) return
    const built = clarifyAnswer(question.field, raw, ctx)
    if (!built.ok) {
      setError(built.error)
      return
    }
    setError(null)
    update.mutate(
      { id: detail.id, expectedVersion: detail.version, fields: built.patch },
      {
        onSuccess: (after) => {
          if (after.request)
            toast({
              title: `Создана заявка № ${after.request.id}`,
              tone: 'ok',
            })
          onAnswered()
        },
      },
    )
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    answer(text)
  }

  // Цифры 1–9 выбирают вариант, пока фокус не в поле ввода.
  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return
    const n = Number(e.key)
    const option = Number.isInteger(n) && n >= 1 ? question.options[n - 1] : undefined
    if (option) {
      e.preventDefault()
      answer(option.value)
    }
  }

  const serverError = update.error
    ? isApiError(update.error) && update.error.code === 'version_conflict'
      ? 'Сведения изменились — вопрос обновится, ответьте ещё раз.'
      : isApiError(update.error)
        ? update.error.message
        : 'Не удалось сохранить ответ'
    : null
  const reason = question.suggestedText ? null : SERVER_REASON_NOISE.has(question.reason) ? null : question.reason
  const hasInput = question.kind !== 'choice'

  return (
    <form ref={rootRef} onSubmit={submit} onKeyDown={onKeyDown} aria-label="Уточнение сведений" className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="type-label">
          Уточнение · осталось {remaining}
        </span>
        <TextButton onClick={onFreeText} className="inline-flex items-center gap-1">
          <MessageSquareText aria-hidden className="size-3.5" />
          Ответить сообщением
        </TextButton>
      </div>

      <div className="grid gap-0.5">
        <p id={`clarify-${question.field}`} className="text-[14px] leading-5 font-semibold text-ink">
          {question.question}
        </p>
        {question.suggestedText && question.kind !== 'choice' ? (
          <p className="text-[12px] leading-4 text-ink-3">
            DeepSeek предполагает: <b className="font-semibold text-risk">{question.suggestedText}</b> — подтвердите или укажите другое
          </p>
        ) : reason ? (
          <p className="text-[12px] leading-4 text-ink-3">{reason}</p>
        ) : null}
      </div>

      {question.options.length ? (
        <ul role="list" aria-labelledby={`clarify-${question.field}`} className="grid max-h-[212px] gap-1 overflow-y-auto">
          {question.options.map((o, i) => (
            <li key={o.value}>
              <button
                type="button"
                data-clarify-first={i === 0 || undefined}
                disabled={update.isPending}
                onClick={() => answer(o.value)}
                className={cn(
                  'group grid w-full grid-cols-[20px_1fr] items-start gap-2 border px-2.5 py-1.5 text-left transition-colors focus-ring',
                  'border-field-line bg-field hover:border-blue hover:bg-blue-soft disabled:opacity-60',
                  o.suggested && 'border-risk-line',
                )}
              >
                <span className="grid h-5 place-items-center border border-field-line text-[11px] leading-4 text-ink-3 tabular-nums group-hover:border-blue group-hover:text-blue">
                  {i + 1}
                </span>
                <span className="grid gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2 text-[13px] leading-5 text-ink">
                    {o.label}
                    {o.suggested ? <span className="text-[11px] leading-4 text-risk">предположение DeepSeek — подтвердить</span> : null}
                  </span>
                  {o.hint ? <span className="text-[11px] leading-4 text-ink-3">{o.hint}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {hasInput ? (
        <div className="flex items-start gap-2">
          {question.kind === 'number' ? (
            <NumberField
              data-clarify-first={question.options.length ? undefined : true}
              aria-labelledby={`clarify-${question.field}`}
              unit={question.unit}
              placeholder={question.placeholder}
              value={text}
              invalid={Boolean(error)}
              onChange={(e) => setText(e.target.value)}
              boxClassName="flex-1"
            />
          ) : (
            <TextField
              data-clarify-first={question.options.length ? undefined : true}
              aria-labelledby={`clarify-${question.field}`}
              placeholder={question.options.length ? `${question.placeholder ?? ''} или другое время`.trim() : question.placeholder}
              value={text}
              maxLength={question.field === 'cargo_name' ? 120 : 200}
              invalid={Boolean(error)}
              onChange={(e) => setText(e.target.value)}
              boxClassName="flex-1"
            />
          )}
          <Button type="submit" variant="primary" loading={update.isPending} icon={<ArrowRight aria-hidden className="size-4" />}>
            Ответить
          </Button>
        </div>
      ) : null}

      {error || serverError ? (
        <p role="alert" className="text-[12px] leading-4 font-[550] text-fail">
          {error ?? serverError}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] leading-4 text-ink-3">
          {question.options.length > 1 ? `1–${Math.min(question.options.length, 9)} — выбрать` : question.options.length ? '1 — выбрать' : 'Enter — ответить'}
        </p>
        <Button type="button" variant="ghost" size="m" onClick={onSkip} disabled={update.isPending}>
          Пропустить
        </Button>
      </div>
    </form>
  )
}
