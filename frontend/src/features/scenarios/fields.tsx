/**
 * Поля столбца сравнения: число, сегменты, погода. Собраны из shared/ui; подпись поля — заголовок строки
 * таблицы, поэтому у каждого элемента своё `aria-label` вида «Температура — Базовый».
 */
import { RotateCcw } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'
import { IconButton, NumberField, ProvenanceTag, SegmentedControl, Select, Tooltip, type SegmentOption } from '@/shared/ui'
import { describeValue, PRECIPITATION_LABEL, PRESET_LABEL } from './display'
import { differenceFor, type InputDifference, type InputPath, type NumberPath, type Precipitation, type PresetId, type Provenance, type Tri } from './inputs'
import type { ScenarioEditor } from './useScenarioEditor'

/** a — базовый, b — осторожный (как в запросе `/scenarios/diff?a=base&b=cautious`). */
export type Side = 'a' | 'b'

export interface CellContext {
  editor: ScenarioEditor
  side: Side
  /** «Базовый» / «Осторожный» — для имён полей. */
  columnName: string
  differences: readonly InputDifference[] | undefined
  disabled?: boolean
}

/** Синяя точка «отличается» с подсказкой «в базовом: −12 °C». Место под точку есть всегда — поля не прыгают. */
export function DiffDot({ ctx, path }: { ctx: CellContext; path: InputPath }) {
  const diff = differenceFor(ctx.differences, path)
  if (!diff) return <span aria-hidden className="size-4 shrink-0" />
  const other = ctx.side === 'a' ? diff.b : diff.a
  const text = `${ctx.side === 'a' ? 'в осторожном' : 'в базовом'}: ${describeValue(path, other)}`
  return (
    <Tooltip content={text}>
      <span
        role="img"
        tabIndex={0}
        aria-label={`Отличается, ${text}`}
        data-diff-dot={path}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-pill focus-ring"
      >
        <span className="size-2 rounded-pill bg-blue" />
      </span>
    </Tooltip>
  )
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="text-[12px] leading-4 font-[550] text-fail">
      {children}
    </p>
  )
}

export function NumberInput({
  ctx,
  path,
  unit,
  label,
  placeholder,
  className,
}: {
  ctx: CellContext
  path: NumberPath
  unit: string
  /** Имя поля без столбца: «Температура». */
  label: string
  placeholder?: string
  className?: string
}) {
  const errId = useId()
  const error = ctx.editor.errors[path]
  return (
    <div className={cn('grid min-w-0 flex-1 content-start gap-1', className)}>
      <div className="flex min-w-0 items-center gap-1">
        <NumberField
          value={ctx.editor.text(path)}
          onChange={(e) => ctx.editor.setNumber(path, e.currentTarget.value)}
          unit={unit}
          invalid={Boolean(error)}
          disabled={ctx.disabled}
          placeholder={placeholder}
          aria-label={`${label} — ${ctx.columnName}`}
          aria-describedby={error ? errId : undefined}
          boxClassName="px-2.5"
          data-path={path}
        />
        <DiffDot ctx={ctx} path={path} />
      </div>
      {error ? <FieldError id={errId}>{error}</FieldError> : null}
    </div>
  )
}

const PRESET_OPTIONS = (['favorable', 'cautious', 'adverse', 'custom'] as const).map((id) => ({ value: id, label: PRESET_LABEL[id] }))

export function PresetInput({ ctx }: { ctx: CellContext }) {
  const errId = useId()
  const error = ctx.editor.errors['weather.preset']
  return (
    <div className="grid min-w-0 flex-1 gap-1">
      <div className="flex min-w-0 items-center gap-1">
        <Select<PresetId>
          options={PRESET_OPTIONS}
          value={ctx.editor.inputs?.weather.preset}
          onValueChange={(v) => ctx.editor.setPreset(v)}
          disabled={ctx.disabled}
          invalid={Boolean(error)}
          aria-label={`Погода — ${ctx.columnName}`}
        />
        <DiffDot ctx={ctx} path="weather.preset" />
      </div>
      {error ? <FieldError id={errId}>{error}</FieldError> : null}
    </div>
  )
}

const PRECIPITATION_OPTIONS: readonly SegmentOption<Precipitation>[] = (['none', 'light', 'heavy'] as const).map((v) => ({
  value: v,
  label: PRECIPITATION_LABEL[v],
}))

const TRI_OPTIONS: readonly SegmentOption<Tri>[] = [
  { value: 'yes', label: 'Да' },
  { value: 'no', label: 'Нет' },
  { value: 'unknown', label: 'Неизв.', ariaLabel: 'Неизвестно' },
]

export function ChoiceInput<V extends string>({
  ctx,
  path,
  label,
  options,
  value,
}: {
  ctx: CellContext
  path: InputPath
  label: string
  options: readonly SegmentOption<V>[]
  value: V | null | undefined
}) {
  const errId = useId()
  const error = ctx.editor.errors[path]
  return (
    <div className="grid min-w-0 flex-1 gap-1">
      <div className="flex min-w-0 items-center gap-1">
        <SegmentedControl<V>
          options={options}
          value={value ?? null}
          onValueChange={(v) => ctx.editor.setValue(path, v)}
          disabled={ctx.disabled}
          invalid={Boolean(error)}
          aria-label={`${label} — ${ctx.columnName}`}
          className="min-w-0 flex-1"
        />
        <DiffDot ctx={ctx} path={path} />
      </div>
      {error ? <FieldError id={errId}>{error}</FieldError> : null}
    </div>
  )
}

export function PrecipitationInput({ ctx }: { ctx: CellContext }) {
  return (
    <ChoiceInput
      ctx={ctx}
      path="weather.precipitation"
      label="Осадки"
      options={PRECIPITATION_OPTIONS}
      value={ctx.editor.inputs?.weather.precipitation}
    />
  )
}

export function ChargingInput({ ctx }: { ctx: CellContext }) {
  return (
    <ChoiceInput
      ctx={ctx}
      path="infrastructure.charging_site"
      label="Зарядка на площадке"
      options={TRI_OPTIONS}
      value={ctx.editor.inputs?.infrastructure.charging_site}
    />
  )
}

/** Метка происхождения строки; `null` — места не занимает. */
export function RowProvenance({ provenance }: { provenance: Provenance | null }) {
  if (!provenance) return null
  return <ProvenanceTag kind={provenance.kind} note={provenance.note} asOf={provenance.as_of} className="mt-2.5" />
}

/** «Сбросить к справочнику» для скорости и тарифов дрона. */
export function ResetOverride({ ctx, what, label }: { ctx: CellContext; what: 'speed' | 'tariffs'; label: string }) {
  return (
    <IconButton label={`${label} — ${ctx.columnName}: вернуть значения справочника`} onClick={() => ctx.editor.reset(what)} disabled={ctx.disabled}>
      <RotateCcw aria-hidden className="size-4" />
    </IconButton>
  )
}
