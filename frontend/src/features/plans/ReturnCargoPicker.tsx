/**
 * Блок «Обратный груз» (DESIGN §3.7): радиогруппа — «Порожний возврат» (по умолчанию), встречные заявки
 * с вердиктом и причиной словами, «Свой груз…». Недоступная заявка видна, но не выбирается — причина рядом.
 * Радиогруппа Radix: Tab попадает в выбранный пункт, стрелки переключают, недоступные пропускаются.
 */
import { RadioGroup } from 'radix-ui'
import { useId, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { Skeleton } from '@/shared/ui'
import { candidateEffect, candidateMeta, candidateTitle, verdictInfo, type VerdictTone } from './display'
import { isSelectable, type ReturnCandidate, type ReturnRadioValue } from './selection'

export interface ReturnCargoPickerProps {
  value: ReturnRadioValue
  onValueChange: (value: ReturnRadioValue) => void
  candidates: readonly ReturnCandidate[] | null
  loading: boolean
  /** Пересчитываются при смене транспорта, старта или условий: приглушены. */
  pending: boolean
  /** Текст при отсутствии встречных заявок. */
  emptyText: string
  /** Плашка у места действия (конфликт брони, ошибка загрузки). */
  notice?: ReactNode
  /** Форма своего груза — под радиогруппой, когда выбран «Свой груз…». */
  manualForm?: ReactNode
  labelId: string
}

const TONE_CLASS: Record<VerdictTone, string> = {
  ok: 'text-ok',
  risk: 'text-risk',
  fail: 'text-fail',
}

export function ReturnCargoPicker({
  value,
  onValueChange,
  candidates,
  loading,
  pending,
  emptyText,
  notice,
  manualForm,
  labelId,
}: ReturnCargoPickerProps) {
  return (
    <div className="grid gap-2">
      {notice}
      <RadioGroup.Root
        value={value}
        onValueChange={(v) => onValueChange(v as ReturnRadioValue)}
        aria-labelledby={labelId}
        loop
        className={cn('grid gap-1.5 transition-opacity duration-(--dur-fast)', pending && 'opacity-60')}
        aria-busy={pending || undefined}
      >
        <Option value="empty" checked={value === 'empty'} title="Порожний возврат" meta="Транспорт возвращается без груза" />

        {loading && !candidates ? (
          <div className="grid gap-1.5" aria-hidden>
            <Skeleton className="h-14" rounded="card" />
          </div>
        ) : candidates && candidates.length > 0 ? (
          candidates.map((c) => {
            const v = verdictInfo(c)
            const selectable = isSelectable(c)
            const val = `request:${c.request.id}` as const
            return (
              <Option
                key={c.request.id}
                value={val}
                checked={value === val}
                disabled={!selectable}
                title={candidateTitle(c)}
                meta={candidateMeta(c)}
                verdict={<span className={cn('shrink-0 text-[12px] leading-4 font-semibold', TONE_CLASS[v.tone])}>{v.label}</span>}
                detail={
                  v.reason ? (
                    <span className={cn('block text-[12px] leading-4 font-[550]', v.tone === 'fail' ? 'text-fail' : 'text-risk')}>{v.reason}</span>
                  ) : (
                    candidateEffect(c) && <span className="block text-[12px] leading-4 text-ink-3 tabular-nums">{candidateEffect(c)}</span>
                  )
                }
              />
            )
          })
        ) : (
          <p className="rounded-card border border-dashed border-field-line px-3 py-2.5 type-secondary text-ink-3">{emptyText}</p>
        )}

        <Option value="manual" checked={value === 'manual'} title="Свой груз…" meta="Те же поля, что у заявки; заявка создастся при подтверждении" />
      </RadioGroup.Root>
      {value === 'manual' ? manualForm : null}
    </div>
  )
}

function Option({
  value,
  checked,
  disabled,
  title,
  meta,
  verdict,
  detail,
}: {
  value: string
  checked: boolean
  disabled?: boolean
  title: string
  meta?: string
  verdict?: ReactNode
  detail?: ReactNode
}) {
  const id = useId()
  const describedBy = [meta ? `${id}-meta` : null, detail ? `${id}-detail` : null].filter(Boolean).join(' ') || undefined
  return (
    <RadioGroup.Item
      value={value}
      disabled={disabled}
      aria-labelledby={verdict ? `${id}-title ${id}-verdict` : `${id}-title`}
      aria-describedby={describedBy}
      className={cn(
        'group grid w-full grid-cols-[18px_1fr] items-start gap-2.5 rounded-card border px-3 py-2.5 text-left transition-[background,border-color,box-shadow] duration-(--dur-fast) focus-ring',
        checked
          ? 'border-blue bg-(image:--selected-gradient) shadow-[0_0_0_3px_var(--blue-ring)]'
          : 'border-field-line bg-field hover:bg-field-strong',
        disabled && 'cursor-not-allowed hover:bg-field',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'mt-0.5 grid size-[18px] place-items-center rounded-pill border-2',
          checked ? 'border-blue' : 'border-ink-4',
          disabled && 'border-dashed',
        )}
      >
        <RadioGroup.Indicator className="size-2 rounded-pill bg-blue" />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="flex items-start justify-between gap-2">
          <span id={`${id}-title`} className={cn('text-[13px] leading-[18px] font-semibold', disabled ? 'text-ink-2' : 'text-ink')}>
            {title}
          </span>
          {verdict ? <span id={`${id}-verdict`}>{verdict}</span> : null}
        </span>
        {meta ? (
          <span id={`${id}-meta`} className="block text-[12px] leading-4 text-ink-2">
            {meta}
          </span>
        ) : null}
        {detail ? <span id={`${id}-detail`}>{detail}</span> : null}
      </span>
    </RadioGroup.Item>
  )
}
