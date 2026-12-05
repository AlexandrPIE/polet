/**
 * Боковой лист «Тарифы и параметры транспорта» (DESIGN §3.1 п. 4): скорость и три тарифа на каждый вид
 * транспорта. Значения справочника — метка «модель»; изменённые — «ввод» и «Сбросить».
 *
 * Переопределения — `vehicle_overrides` контракта: `speed_kmh = null` — скорость справочника; `tariffs = null` —
 * тарифы справочника, объект — полная замена трёх тарифов (`null` внутри — тариф отсутствует, стоимость
 * «Нет данных»). Пустое поле тарифа — это «тарифа нет», а не ноль.
 */
import { formatKm, formatMass, formatMinutes } from '@/shared/lib/format'
import { Card, ModeIcon, MODE_NAME, SideSheet, TextButton, type Mode } from '@/shared/ui'
import { CommitNumberField } from './fields/CommitNumberField'
import { RULES } from './fields/rules'
import { MODES, type Source, type Tariffs, type Vehicle, type VehicleOverride, type VehicleOverrides } from './labels'
import { Prov } from './Prov'

export interface TariffsSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Записи справочника (без переопределений) для выбранного дрона, автомобиля и вертолёта. */
  vehicles: Record<Mode, Vehicle | null>
  overrides: VehicleOverrides
  /** Нет обработчика — только просмотр. */
  onOverridesChange?: (overrides: VehicleOverrides) => void
  sources?: readonly Source[] | null
}

const TARIFF_FIELDS: { key: keyof Tariffs; label: string; unit: string }[] = [
  { key: 'fixed_rub', label: 'За цикл', unit: '₽' },
  { key: 'per_km_rub', label: 'За км', unit: '₽' },
  { key: 'per_hour_rub', label: 'За час', unit: '₽' },
]

export function TariffsSheet({ open, onOpenChange, vehicles, overrides, onOverridesChange, sources }: TariffsSheetProps) {
  function setOverride(mode: Mode, next: VehicleOverride | null) {
    if (!onOverridesChange) return
    const clean = next && next.speed_kmh === null && next.tariffs === null ? null : next
    onOverridesChange({ ...overrides, [mode]: clean })
  }

  return (
    <SideSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Тарифы и параметры транспорта"
      description="Модельные значения. Изменённые помечаются «ввод»; пустой тариф — тарифа нет, стоимость «Нет данных»."
    >
      {MODES.map((mode) => {
        const v = vehicles[mode]
        if (!v) return null
        const ov = overrides[mode] ?? null
        const tariffs = ov?.tariffs ?? v.tariffs
        const changed = ov !== null
        return (
          <Card key={mode} as="section" aria-label={MODE_NAME[mode]} className="gap-2.5">
            <div className="flex items-center gap-2">
              <ModeIcon mode={mode} chip />
              <div className="min-w-0 flex-1">
                <h3 className="type-section text-ink">{MODE_NAME[mode]}</h3>
                <p className="type-hint">{v.name}</p>
              </div>
              {changed && onOverridesChange ? (
                <TextButton className="min-h-7 px-1 text-[12px]" onClick={() => setOverride(mode, null)}>
                  Сбросить
                </TextButton>
              ) : null}
            </div>
            <CommitNumberField
              fieldKey={`vehicles.${mode}.speed_kmh`}
              label="Средняя скорость"
              unit="км/ч"
              value={ov?.speed_kmh ?? v.speed_kmh}
              rule={RULES.speed}
              invalidCommit="keep"
              disabled={!onOverridesChange}
              labelAside={<Prov value={ov?.speed_kmh != null ? userInput : v.provenance} sources={sources} />}
              onCommit={(speed) => {
                if (speed === null) return
                setOverride(mode, { speed_kmh: speed === v.speed_kmh ? null : speed, tariffs: ov?.tariffs ?? null })
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="type-label">Тарифы перевозки</span>
              <Prov
                value={TARIFF_FIELDS.some((f) => ov?.tariffs && ov.tariffs[f.key] !== v.tariffs[f.key]) ? userInput : v.tariffs_provenance}
                sources={sources}
              />
            </div>
            <div className="-mt-1 grid grid-cols-3 gap-2">
              {TARIFF_FIELDS.map((f) => (
                <CommitNumberField
                  key={f.key}
                  fieldKey={`vehicles.${mode}.tariffs.${f.key}`}
                  label={f.label}
                  unit={f.unit}
                  value={tariffs[f.key]}
                  rule={RULES.tariff}
                  invalidCommit="keep"
                  disabled={!onOverridesChange}
                  placeholder="нет"
                  onCommit={(value) => {
                    const next: Tariffs = { ...tariffs, [f.key]: value }
                    const same = TARIFF_FIELDS.every((t) => next[t.key] === v.tariffs[t.key])
                    setOverride(mode, { speed_kmh: ov?.speed_kmh ?? null, tariffs: same ? null : next })
                  }}
                />
              ))}
            </div>
            <p className="type-hint">
              Грузоподъёмность {formatMass(v.payload_kg)}
              {v.range_km !== null ? ` · дальность ${formatKm(v.range_km)}` : ''} · подготовка {formatMinutes(v.prep_min)} · передача{' '}
              {formatMinutes(v.unload_min)} · обслуживание {formatMinutes(v.service_min)}
            </p>
          </Card>
        )
      })}
      <p className="type-hint">
        Стоимость цикла = выезд + ₽/км × пробег туда и обратно + ₽/ч × длительность цикла. Плечо дрона и вертолёта — по модельной
        воздушной линии, автомобиля — по дороге.
      </p>
    </SideSheet>
  )
}

const userInput = { kind: 'user_input' as const, source_id: null, note: 'Изменено пользователем', as_of: null }
