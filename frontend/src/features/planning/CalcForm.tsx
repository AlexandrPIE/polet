/**
 * Левая панель «Новый расчёт» (DESIGN §3.1): груз, обратная загрузка, срок и аппарат.
 *
 * Значения пишутся в черновик стора (`setDraft`) сразу после проверки поля; неверный ввод очищает значение
 * в черновике, и предварительный расчёт не идёт, пока ошибка не исправлена (features/workspace/fieldErrors.ts).
 * Следствия ввода под полями: масса единицы — подсказка; число рейсов — из результата расчёта дрона.
 */
import { useRef, useState } from 'react'
import type { Schema } from '@/api/client'
import { CommitNumberField, RULES, type CalculationResult } from '@/features/results'
import { useRegisterField, useErrorsRevealed } from '@/features/workspace/fieldErrors'
import { useWorkspace, type OrderDraft } from '@/features/workspace/store'
import { formatKm, formatMass, isPresent, plural } from '@/shared/lib/format'
import { Checkbox, Field, SectionTitle, Select, Separator, Switch, TextField } from '@/shared/ui'
import { defaultReturn } from './draft'

type Reference = Schema<'Reference'>
type ForwardDraft = Schema<'ForwardCargoDraft'>
type ReturnDraft = Schema<'ReturnCargoDraft'>

const CUSTOM = '__custom'

function patchForward(patch: Partial<ForwardDraft>) {
  const { draft, setDraft } = useWorkspace.getState()
  setDraft({ forward: { ...(draft.forward ?? {}), ...patch } })
}

function patchReturn(patch: Partial<ReturnDraft>) {
  const { draft, setDraft } = useWorkspace.getState()
  if (!draft.return_cargo) return
  setDraft({ return_cargo: { ...draft.return_cargo, ...patch } })
}

export function CalcForm({ draft, reference, result }: { draft: OrderDraft; reference: Reference; result: CalculationResult | null }) {
  const setDraft = useWorkspace((s) => s.setDraft)
  const forward = draft.forward ?? {}
  const ret = draft.return_cargo ?? null
  const rememberedReturn = useRef<ReturnDraft | null>(null)
  const drones = reference.vehicles.filter((v) => v.mode === 'drone')
  const drone = drones.find((v) => v.id === draft.drone_id) ?? null

  // Следствие ввода: масса единицы (подсказка) и число рейсов дрона — из результата расчёта.
  const unitMass = isPresent(forward.weight_kg) && isPresent(forward.units) && forward.units >= 1 ? forward.weight_kg / forward.units : null
  const droneResult = result?.vehicles.drone ?? null
  const droneMatches = droneResult && droneResult.vehicle_id === draft.drone_id
  const trips = droneMatches && isPresent(droneResult.cycles_count) ? droneResult.cycles_count : null
  const forwardHint =
    unitMass !== null
      ? [
          `${formatMass(unitMass)} на единицу`,
          trips !== null && drone ? `${trips} ${plural(trips, ['рейс', 'рейса', 'рейсов'])} при грузоподъёмности ${formatMass(drone.payload_kg)}` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined
  const returnUnitMass = ret && isPresent(ret.weight_kg) && isPresent(ret.units) && ret.units >= 1 ? ret.weight_kg / ret.units : null

  function toggleReturn(on: boolean) {
    if (on) setDraft({ return_cargo: rememberedReturn.current ?? defaultReturn(reference) })
    else {
      rememberedReturn.current = ret
      setDraft({ return_cargo: null })
    }
  }

  return (
    <div className="grid gap-2.5">
      <SectionTitle>Груз</SectionTitle>
      <CargoNameField
        fieldKey="forward.name"
        label="Тип груза"
        value={forward.name ?? ''}
        presets={reference.cargo_presets.filter((p) => p.direction === 'forward').map((p) => p.name)}
        onChange={(name) => patchForward({ name })}
      />
      <div className="grid grid-cols-2 gap-2">
        <CommitNumberField
          fieldKey="forward.weight_kg"
          label="Общий вес"
          unit="кг"
          value={forward.weight_kg}
          rule={RULES.weight}
          onCommit={(weight_kg) => patchForward({ weight_kg })}
        />
        <CommitNumberField
          fieldKey="forward.units"
          label="Количество"
          unit="шт"
          value={forward.units}
          rule={RULES.units}
          onCommit={(units) => patchForward({ units })}
        />
      </div>
      {forwardHint ? <p className="-mt-1 type-hint">{forwardHint}</p> : null}
      <Checkbox
        label="Можно разделить на несколько рейсов"
        checked={forward.divisible ?? false}
        onCheckedChange={(divisible) => patchForward({ divisible })}
      />
      <CommitNumberField
        fieldKey="forward.ready_after_min"
        label="Готов через"
        unit="мин от расчёта"
        value={forward.ready_after_min}
        rule={RULES.readyAfter}
        onCommit={(ready_after_min) => patchForward({ ready_after_min })}
      />

      <Separator className="my-1" />

      <Switch label="Обратная загрузка" description="Забрать груз с площадки" checked={ret !== null} onCheckedChange={toggleReturn} />
      {ret ? (
        <>
          <CargoNameField
            fieldKey="return_cargo.name"
            label="Груз"
            value={ret.name ?? ''}
            presets={reference.cargo_presets.filter((p) => p.direction === 'return').map((p) => p.name)}
            onChange={(name) => patchReturn({ name })}
          />
          <div className="grid grid-cols-2 gap-2">
            <CommitNumberField
              fieldKey="return_cargo.weight_kg"
              label="Вес"
              unit="кг"
              value={ret.weight_kg}
              rule={RULES.weight}
              onCommit={(weight_kg) => patchReturn({ weight_kg })}
            />
            <CommitNumberField
              fieldKey="return_cargo.units"
              label="Мест"
              unit="шт"
              value={ret.units}
              rule={RULES.units}
              onCommit={(units) => patchReturn({ units })}
            />
          </div>
          {returnUnitMass !== null ? <p className="-mt-1 type-hint">{`${formatMass(returnUnitMass)} на место`}</p> : null}
          <CommitNumberField
            fieldKey="return_cargo.ready_after_min"
            label="Готов через"
            unit="мин от расчёта"
            value={ret.ready_after_min}
            rule={RULES.readyAfter}
            onCommit={(ready_after_min) => patchReturn({ ready_after_min })}
          />
          <Checkbox label="Можно разделить на несколько рейсов" checked={ret.divisible ?? false} onCheckedChange={(divisible) => patchReturn({ divisible })} />
        </>
      ) : null}

      <Separator className="my-1" />

      <SectionTitle>Срок и аппарат</SectionTitle>
      <div className="grid grid-cols-[1fr_1.7fr] gap-2">
        <CommitNumberField
          fieldKey="deadline_h"
          label="Срок"
          unit="ч"
          value={draft.deadline_h}
          rule={RULES.deadline}
          onCommit={(deadline_h) => setDraft({ deadline_h })}
        />
        <Field label="Дрон">
          <Select
            options={drones.map((v) => ({
              value: v.id,
              label: v.name,
              description: `грузоподъёмность ${formatMass(v.payload_kg)}${v.range_km !== null ? ` · дальность ${formatKm(v.range_km)}` : ''}`,
            }))}
            value={draft.drone_id ?? undefined}
            onValueChange={(drone_id) => setDraft({ drone_id })}
          />
        </Field>
      </div>
    </div>
  )
}

/** Название груза: пресеты справочника и «Свой вариант» → текстовое поле. */
function CargoNameField({
  fieldKey,
  label,
  value,
  presets,
  onChange,
}: {
  fieldKey: string
  label: string
  value: string
  presets: string[]
  onChange: (name: string) => void
}) {
  const [customChosen, setCustomChosen] = useState(false)
  const custom = customChosen || (value !== '' && !presets.includes(value)) || (value === '' && presets.length === 0)
  const [touched, setTouched] = useState(false)
  const revealed = useErrorsRevealed()
  const input = useRef<HTMLInputElement | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const error = value.trim() === '' ? 'Укажите название груза' : value.length > 120 ? 'Название — не длиннее 120 знаков' : null
  useRegisterField(fieldKey, error, () => (custom ? input.current : trigger.current))
  const shown = error && (touched || revealed) ? error : null

  return (
    <>
      <Field label={label} error={custom ? null : shown}>
        <Select
          ref={trigger}
          options={[...presets.map((p) => ({ value: p, label: p })), { value: CUSTOM, label: 'Свой вариант' }]}
          value={custom ? CUSTOM : value || undefined}
          placeholder="Выберите груз"
          onValueChange={(v) => {
            if (v === CUSTOM) {
              setCustomChosen(true)
              if (presets.includes(value)) onChange('')
              requestAnimationFrame(() => input.current?.focus())
            } else {
              setCustomChosen(false)
              onChange(v)
            }
          }}
        />
      </Field>
      {custom ? (
        <Field label="Название груза" error={shown}>
          <TextField
            ref={input}
            value={value}
            maxLength={120}
            placeholder="Например, «Манометр»"
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => setTouched(true)}
          />
        </Field>
      ) : null}
    </>
  )
}
