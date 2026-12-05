/**
 * Карточка «Условия» (DESIGN §3.1 п. 3): погода и инфраструктура рейса.
 *
 * - Погода: Благоприятная · Осторожная · Неблагоприятная · Своя; строка значений с коэффициентами;
 *   «Настроить» раскрывает поля своей погоды (любое изменение делает погоду «Своей»).
 * - Инфраструктура: площадки и зарядка — Да · Нет · Неизвестно; связь на маршруте.
 *   У каждого значения — метка происхождения из `provenance_map` (модель точки или «ввод»), «Сбросить» —
 *   к значениям справочника для текущих точек.
 * Без обработчиков карточка только показывает значения.
 */
import { Settings2 } from 'lucide-react'
import { useId, useState } from 'react'
import { cn } from '@/shared/lib/cn'
import { formatNumber, formatTemperature, formatVisibility, formatWind } from '@/shared/lib/format'
import { Card, SegmentedControl, TextButton, TriState, type Tri } from '@/shared/ui'
import { CommitNumberField } from './fields/CommitNumberField'
import { RULES } from './fields/rules'
import {
  CONNECTIVITY_LABEL,
  PRECIPITATION_LABEL,
  PRECIPITATION_SHORT,
  WEATHER_PRESET_LABEL,
  type Connectivity,
  type Infrastructure,
  type Precipitation,
  type ProvenanceMap,
  type Source,
  type Weather,
  type WeatherPreset,
} from './labels'
import { Prov, provAt } from './Prov'

export interface ConditionsCardProps {
  weather: Weather | null
  infrastructure: Infrastructure | null
  /** Погодные сценарии справочника. */
  presets: readonly WeatherPreset[]
  /** `resolved.provenance_map` текущего результата. */
  provenanceMap?: ProvenanceMap | null
  /** Инфраструктура по справочнику для текущих точек — для «Сбросить» и метки «ввод» до расчёта. */
  defaultInfrastructure?: Infrastructure | null
  onWeatherChange?: (weather: Weather) => void
  onInfrastructureChange?: (infrastructure: Infrastructure) => void
  sources?: readonly Source[] | null
  className?: string
}

type PresetChoice = Weather['preset']

const PRESET_OPTIONS = [
  { value: 'favorable', label: 'Благопр.', ariaLabel: 'Благоприятная' },
  { value: 'cautious', label: 'Осторожн.', ariaLabel: 'Осторожная' },
  { value: 'adverse', label: 'Неблагопр.', ariaLabel: 'Неблагоприятная' },
  { value: 'custom', label: 'Своя' },
] as const satisfies readonly { value: PresetChoice; label: string; ariaLabel?: string }[]

const INFRA_ROWS: { key: Exclude<keyof Infrastructure, 'connectivity'>; label: string }[] = [
  { key: 'pad_origin', label: 'Площадка в пункте А' },
  { key: 'pad_destination', label: 'Площадка в пункте Б' },
  { key: 'charging_base', label: 'Зарядка в пункте А' },
  { key: 'charging_site', label: 'Зарядка в пункте Б' },
]

const CONNECTIVITY_OPTIONS = (['full', 'partial', 'unknown'] as const).map((v) => ({
  value: v,
  label: v === 'unknown' ? 'Неизв.' : CONNECTIVITY_LABEL[v],
  ariaLabel: CONNECTIVITY_LABEL[v],
}))

/** «×0,9» */
function factor(v: number): string {
  return `×${formatNumber(v, { maxFraction: 2, minFraction: 1 })}`
}

export function weatherSummary(w: Weather): string {
  return `${formatTemperature(w.temperature_c)} · ветер ${formatWind(w.wind_ms)} · ${PRECIPITATION_LABEL[w.precipitation]} · видимость ${formatVisibility(w.visibility_m)}`
}

export function weatherFactorsSummary(w: Weather): string {
  const f = w.factors
  return `скорость: дрон ${factor(f.drone_speed)}, авто ${factor(f.car_speed)}, вертолёт ${factor(f.helicopter_speed)} · дальность дрона ${factor(f.drone_range)}`
}

export function ConditionsCard({
  weather,
  infrastructure,
  presets,
  provenanceMap,
  defaultInfrastructure,
  onWeatherChange,
  onInfrastructureChange,
  sources,
  className,
}: ConditionsCardProps) {
  const [tuning, setTuning] = useState(false)
  const presetLabelId = useId()
  const connLabelId = useId()
  const editableWeather = Boolean(onWeatherChange)
  const editableInfra = Boolean(onInfrastructureChange)

  function choosePreset(choice: PresetChoice) {
    if (!weather || !onWeatherChange) return
    if (choice === 'custom') {
      onWeatherChange({ ...weather, preset: 'custom' })
      setTuning(true)
      return
    }
    const p = presets.find((x) => x.id === choice)
    if (p) onWeatherChange({ ...p.weather, preset: p.id })
  }

  function patchWeather(patch: Partial<Weather>) {
    if (!weather || !onWeatherChange) return
    onWeatherChange({ ...weather, ...patch, preset: 'custom' })
  }

  function patchFactor(key: keyof Weather['factors'], v: number | null) {
    if (!weather || v === null) return
    patchWeather({ factors: { ...weather.factors, [key]: v } })
  }

  function setInfra(key: keyof Infrastructure, v: Tri | Connectivity) {
    if (!infrastructure || !onInfrastructureChange) return
    onInfrastructureChange({ ...infrastructure, [key]: v } as Infrastructure)
  }

  const infraProv = (key: keyof Infrastructure) => {
    const p = provAt(provenanceMap, `infrastructure.${key}`)
    // До расчёта (или пока результат не догнал ввод) — сравнение со справочником для текущих точек.
    if (defaultInfrastructure && infrastructure) {
      const changed = defaultInfrastructure[key] !== infrastructure[key]
      if (changed && p?.kind !== 'user_input') return <Prov value={{ kind: 'user_input', source_id: null, note: 'Изменено пользователем', as_of: null }} />
      if (!changed && p?.kind === 'user_input') return <Prov value={null} />
    }
    return <Prov value={p} sources={sources} />
  }

  const infraChanged =
    defaultInfrastructure && infrastructure
      ? (Object.keys(defaultInfrastructure) as (keyof Infrastructure)[]).some((k) => defaultInfrastructure[k] !== infrastructure[k])
      : false

  return (
    <Card className={cn('gap-2.5', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="type-section text-ink">Условия</h3>
        <Prov value={provAt(provenanceMap, 'weather.preset')} sources={sources} />
      </div>

      {/* Погода */}
      <div className="grid gap-1.5">
        <span id={presetLabelId} className="type-label">
          Погода · модельный сценарий
        </span>
        {weather ? (
          <>
            {editableWeather ? (
              <SegmentedControl aria-labelledby={presetLabelId} options={PRESET_OPTIONS} value={weather.preset} onValueChange={choosePreset} />
            ) : (
              <p className="text-[13px] leading-[18px] font-semibold text-ink">{WEATHER_PRESET_LABEL[weather.preset]}</p>
            )}
            <p className="type-secondary text-ink-2">{weatherSummary(weather)}</p>
            <p className="type-hint">{weatherFactorsSummary(weather)}</p>
            {editableWeather ? (
              <TextButton
                aria-expanded={tuning}
                onClick={() => setTuning((v) => !v)}
                className="inline-flex w-fit items-center gap-1.5 px-0"
              >
                <Settings2 aria-hidden className="size-3.5" />
                {tuning ? 'Скрыть настройки погоды' : 'Настроить'}
              </TextButton>
            ) : null}
            {editableWeather && tuning ? <WeatherEditor weather={weather} onPatch={patchWeather} onFactor={patchFactor} provenanceMap={provenanceMap} /> : null}
          </>
        ) : (
          <p className="type-secondary text-ink-3">Нет данных</p>
        )}
      </div>

      <div role="separator" className="h-px bg-sep" />

      {/* Инфраструктура */}
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="type-label">Инфраструктура</span>
          {editableInfra && infraChanged && defaultInfrastructure ? (
            <TextButton className="min-h-7 px-1 text-[12px]" onClick={() => onInfrastructureChange?.(defaultInfrastructure)}>
              Сбросить к справочнику
            </TextButton>
          ) : null}
        </div>
        {infrastructure ? (
          <>
            {INFRA_ROWS.map((row) => (
              <TriState
                key={row.key}
                label={row.label}
                value={infrastructure[row.key]}
                onValueChange={(v) => setInfra(row.key, v)}
                disabled={!editableInfra}
                aside={infraProv(row.key)}
              />
            ))}
            <div className="flex items-center justify-between gap-2 text-[13px] leading-[18px]">
              <span id={connLabelId} className="flex min-w-0 items-center gap-1.5 text-ink">
                Связь на маршруте
                {infraProv('connectivity')}
              </span>
              <SegmentedControl
                aria-labelledby={connLabelId}
                options={CONNECTIVITY_OPTIONS}
                value={infrastructure.connectivity}
                onValueChange={(v) => setInfra('connectivity', v)}
                disabled={!editableInfra}
                className="w-[170px] shrink-0"
              />
            </div>
          </>
        ) : (
          <p className="type-secondary text-ink-3">Загружаем значения справочника для выбранных точек…</p>
        )}
      </div>
    </Card>
  )
}

function WeatherEditor({
  weather,
  onPatch,
  onFactor,
  provenanceMap,
}: {
  weather: Weather
  onPatch: (patch: Partial<Weather>) => void
  onFactor: (key: keyof Weather['factors'], v: number | null) => void
  provenanceMap?: ProvenanceMap | null
}) {
  const precipId = useId()
  const tag = (path: string) => <Prov value={provAt(provenanceMap, path)} fallback={null} />
  const keep = (fn: (v: number) => void) => (v: number | null) => {
    if (v !== null) fn(v)
  }
  return (
    <div className="grid gap-2 rounded-field border border-sep p-2.5">
      <div className="grid grid-cols-2 gap-2">
        <CommitNumberField
          fieldKey="weather.temperature_c"
          label="Температура"
          unit="°C"
          value={weather.temperature_c}
          rule={RULES.temperature}
          invalidCommit="keep"
          onCommit={keep((v) => onPatch({ temperature_c: v }))}
          labelAside={tag('weather.temperature_c')}
        />
        <CommitNumberField
          fieldKey="weather.wind_ms"
          label="Ветер"
          unit="м/с"
          value={weather.wind_ms}
          rule={RULES.wind}
          invalidCommit="keep"
          onCommit={keep((v) => onPatch({ wind_ms: v }))}
          labelAside={tag('weather.wind_ms')}
        />
      </div>
      <div className="grid gap-1">
        <span id={precipId} className="type-label">
          Осадки
        </span>
        <SegmentedControl<Precipitation>
          aria-labelledby={precipId}
          options={(['none', 'light', 'heavy'] as const).map((v) => ({ value: v, label: PRECIPITATION_SHORT[v] }))}
          value={weather.precipitation}
          onValueChange={(v) => onPatch({ precipitation: v })}
        />
      </div>
      <CommitNumberField
        fieldKey="weather.visibility_m"
        label="Видимость"
        unit="м"
        value={weather.visibility_m}
        rule={RULES.visibility}
        invalidCommit="keep"
        onCommit={keep((v) => onPatch({ visibility_m: v }))}
        labelAside={tag('weather.visibility_m')}
      />
      <p className="type-label">Коэффициенты погоды (множители)</p>
      <div className="grid grid-cols-2 gap-2">
        <CommitNumberField
          fieldKey="weather.factors.drone_speed"
          label="Скорость дрона"
          unit="×"
          value={weather.factors.drone_speed}
          rule={RULES.factor}
          invalidCommit="keep"
          onCommit={(v) => onFactor('drone_speed', v)}
        />
        <CommitNumberField
          fieldKey="weather.factors.drone_range"
          label="Дальность дрона"
          unit="×"
          value={weather.factors.drone_range}
          rule={RULES.factor}
          invalidCommit="keep"
          onCommit={(v) => onFactor('drone_range', v)}
        />
        <CommitNumberField
          fieldKey="weather.factors.car_speed"
          label="Скорость авто"
          unit="×"
          value={weather.factors.car_speed}
          rule={RULES.factor}
          invalidCommit="keep"
          onCommit={(v) => onFactor('car_speed', v)}
        />
        <CommitNumberField
          fieldKey="weather.factors.helicopter_speed"
          label="Скорость вертолёта"
          unit="×"
          value={weather.factors.helicopter_speed}
          rule={RULES.factor}
          invalidCommit="keep"
          onCommit={(v) => onFactor('helicopter_speed', v)}
        />
      </div>
    </div>
  )
}
