/**
 * Происхождение данных (DESIGN §3.5, SPEC §5.6, CLAUDE.md «Происхождение»): источники из `GET /api/reference`
 * и справочники — точки, транспорт, тарифы, погодные сценарии, зоны без связи. У каждого значения — метка
 * происхождения `ProvenanceTag` по `provenance` из справочника; ничего не подставляется на клиенте.
 */
import type { ReactNode } from 'react'
import type { Schema } from '@/api/client'
import { useReference, type Reference } from '@/api/queries'
import {
  formatCoords,
  formatDate,
  formatDistance,
  formatMass,
  formatMinutes,
  formatNumber,
  formatKm,
  formatSpeed,
  formatTariff,
  formatTemperature,
  formatVisibility,
  formatWind,
  NO_DATA,
} from '@/shared/lib/format'
import { Banner, Button, DataTable, MODE_NAME, ProvenanceTag, SkeletonText, type Column } from '@/shared/ui'

type Provenance = Schema<'Provenance'>
type Source = Schema<'Source'>
type Point = Schema<'Point'>
type Vehicle = Schema<'Vehicle'>
type WeatherPreset = Schema<'WeatherPreset'>
type CommZone = Schema<'CommZone'>
type Tri = Point['pad']

/** Короткое имя источника для метки `verified` («OSM» вместо «OpenStreetMap»). */
const SHORT_SOURCE: Record<string, string> = { osm: 'OSM', 'osrm-demo': 'OSRM' }

function sourceName(sources: readonly Source[], id: string | null | undefined, short = false): string | undefined {
  if (!id) return undefined
  if (short && SHORT_SOURCE[id]) return SHORT_SOURCE[id]
  return sources.find((s) => s.id === id)?.name ?? id
}

/** Метка происхождения значения справочника: тип, источник, дата и пояснение — из `Provenance`. */
function Tag({ p, sources }: { p: Provenance; sources: readonly Source[] }) {
  return (
    <ProvenanceTag
      kind={p.kind}
      source={sourceName(sources, p.source_id, p.kind === 'verified')}
      asOf={p.as_of}
      note={p.note ?? undefined}
    />
  )
}

const TRI_TEXT: Record<Tri, string> = { yes: 'да', no: 'нет', unknown: 'неизвестно' }
const PRECIP_TEXT: Record<'none' | 'light' | 'heavy', string> = { none: 'нет', light: 'слабые', heavy: 'сильные' }

function Lines({ children }: { children: ReactNode }) {
  return <div className="grid gap-0.5">{children}</div>
}

function WithTag({ children, tag }: { children: ReactNode; tag: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">{children}</div>
      {tag}
    </div>
  )
}

const factor = (v: number | null | undefined) => (v == null ? NO_DATA : `×${formatNumber(v, { maxFraction: 2 })}`)

// ── Таблицы ──────────────────────────────────────────────────────────────

function sourceColumns(): Column<Source>[] {
  return [
    {
      key: 'name',
      header: 'Источник',
      width: '34%',
      cell: (s) => (
        <Lines>
          {s.url ? (
            <a href={s.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue underline-offset-2 hover:underline focus-ring rounded-[4px]">
              {s.name}
            </a>
          ) : (
            <span className="font-semibold">{s.name}</span>
          )}
          <span className="text-[12px] leading-4 text-ink-3">Лицензия: {s.license ?? NO_DATA}</span>
        </Lines>
      ),
    },
    { key: 'used', header: 'Как используется в Polet', cell: (s) => <span className="text-ink-2">{s.used_for}</span> },
    {
      key: 'kind',
      header: 'Дата · тип',
      width: '22%',
      cell: (s) => (
        <Lines>
          <span className="type-mono">{s.as_of ? formatDate(s.as_of) : <span className="font-sans text-ink-3">{NO_DATA}</span>}</span>
          <ProvenanceTag kind={s.kind} source={s.kind === 'verified' ? (SHORT_SOURCE[s.id] ?? 'источник') : undefined} />
        </Lines>
      ),
    },
  ]
}

function pointColumns(sources: readonly Source[]): Column<Point>[] {
  return [
    {
      key: 'name',
      header: 'Точка',
      width: '30%',
      rowHeader: true,
      cell: (p) => (
        <Lines>
          <span className="text-ink">{p.name}</span>
          <span className="text-[12px] leading-4 text-ink-3">рядом: {p.anchor.description}</span>
        </Lines>
      ),
    },
    {
      key: 'coords',
      header: 'Координаты',
      width: '33%',
      cell: (p) => (
        <WithTag tag={<Tag p={p.anchor.provenance} sources={sources} />}>
          <span className="type-mono">{formatCoords(p.lat, p.lon)}</span>
        </WithTag>
      ),
    },
    {
      key: 'role',
      header: 'Роль и инфраструктура',
      cell: (p) => (
        <WithTag tag={<Tag p={p.provenance} sources={sources} />}>
          <Lines>
            <span>{p.role === 'base' ? (p.has_lab ? 'База и лаборатория' : 'База') : 'Площадка'}</span>
            <span className="text-[12px] leading-4 text-ink-2">
              площадка взлёта: {TRI_TEXT[p.pad]} · зарядка: {TRI_TEXT[p.charging]}
            </span>
          </Lines>
        </WithTag>
      ),
    },
  ]
}

function vehicleColumns(sources: readonly Source[]): Column<Vehicle>[] {
  return [
    {
      key: 'name',
      header: 'Транспорт',
      width: '28%',
      rowHeader: true,
      cell: (v) => (
        <Lines>
          <span className="text-ink">{v.name}</span>
          <span className="text-[12px] leading-4 text-ink-3">{MODE_NAME[v.mode]}</span>
        </Lines>
      ),
    },
    {
      key: 'specs',
      header: 'Характеристики',
      cell: (v) => (
        <WithTag tag={<Tag p={v.provenance} sources={sources} />}>
          <Lines>
            <span>
              до {formatMass(v.payload_kg)} · {formatSpeed(v.speed_kmh)}
              {v.mode === 'drone' ? <> · дальность {formatKm(v.range_km)}</> : null}
            </span>
            <span className="text-[12px] leading-4 text-ink-2">
              подготовка {formatMinutes(v.prep_min)} · обслуживание {formatMinutes(v.service_min)}
            </span>
          </Lines>
        </WithTag>
      ),
    },
    {
      key: 'tariffs',
      header: 'Тарифы',
      width: '30%',
      cell: (v) => (
        <WithTag tag={<Tag p={v.tariffs_provenance} sources={sources} />}>
          <Lines>
            <span>{formatTariff(v.tariffs.fixed_rub, 'вылет')}</span>
            <span>{formatTariff(v.tariffs.per_km_rub, 'км')}</span>
            <span>{formatTariff(v.tariffs.per_hour_rub, 'ч')}</span>
          </Lines>
        </WithTag>
      ),
    },
  ]
}

function weatherColumns(sources: readonly Source[]): Column<WeatherPreset>[] {
  return [
    { key: 'name', header: 'Сценарий', width: '20%', rowHeader: true, cell: (w) => w.name },
    {
      key: 'values',
      header: 'Значения',
      width: '32%',
      cell: (w) => (
        <Lines>
          <span>
            {formatTemperature(w.weather.temperature_c)} · ветер {formatWind(w.weather.wind_ms)}
          </span>
          <span className="text-[12px] leading-4 text-ink-2">
            осадки: {PRECIP_TEXT[w.weather.precipitation]} · видимость {formatVisibility(w.weather.visibility_m)}
          </span>
        </Lines>
      ),
    },
    {
      key: 'factors',
      header: 'Коэффициенты',
      cell: (w) => (
        <WithTag tag={<Tag p={w.provenance} sources={sources} />}>
          <Lines>
            <span className="text-[12px] leading-4">
              дрон: скорость {factor(w.weather.factors.drone_speed)} · дальность {factor(w.weather.factors.drone_range)}
            </span>
            <span className="text-[12px] leading-4">
              автомобиль {factor(w.weather.factors.car_speed)} · вертолёт {factor(w.weather.factors.helicopter_speed)}
            </span>
          </Lines>
        </WithTag>
      ),
    },
  ]
}

function zoneColumns(sources: readonly Source[]): Column<CommZone>[] {
  return [
    { key: 'name', header: 'Зона', width: '36%', rowHeader: true, cell: (z) => z.name },
    { key: 'center', header: 'Центр', cell: (z) => <span className="type-mono">{formatCoords(z.center_lat, z.center_lon)}</span> },
    {
      key: 'radius',
      header: 'Радиус',
      width: '24%',
      cell: (z) => <WithTag tag={<Tag p={z.provenance} sources={sources} />}>{formatDistance(z.radius_m)}</WithTag>,
    },
  ]
}

// ── Раздел ───────────────────────────────────────────────────────────────

function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <h4 className="text-[14px] leading-5 font-semibold text-ink">{title}</h4>
      {children}
    </div>
  )
}

export function DataProvenance() {
  const reference = useReference()
  if (reference.isPending) return <SkeletonText lines={6} />
  if (reference.isError) {
    return (
      <Banner
        tone="fail"
        role="alert"
        action={
          <Button variant="secondary" onClick={() => void reference.refetch()}>
            Повторить
          </Button>
        }
      >
        Справочники не загрузились: {reference.error.message}
      </Banner>
    )
  }
  return <ProvenanceTables reference={reference.data} />
}

export function ProvenanceTables({ reference }: { reference: Reference }) {
  const { sources } = reference
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 type-secondary text-ink-2" aria-label="Типы происхождения">
        <span className="inline-flex items-center gap-1.5">
          <ProvenanceTag kind="verified" source="OSM" /> подтверждённые данные
        </span>
        <span className="inline-flex items-center gap-1.5">
          <ProvenanceTag kind="synthetic" /> модельное значение
        </span>
        <span className="inline-flex items-center gap-1.5">
          <ProvenanceTag kind="user_input" /> введено пользователем
        </span>
        <span className="inline-flex items-center gap-1.5">
          <ProvenanceTag kind="unknown" /> происхождение не подтверждено
        </span>
      </div>
      <Sub title="Источники">
        <DataTable caption="Источники данных" columns={sourceColumns()} rows={sources} getRowKey={(s) => s.id} dense />
      </Sub>
      <Sub title="Точки">
        <DataTable caption="Точки" columns={pointColumns(sources)} rows={reference.points} getRowKey={(p) => p.id} dense />
      </Sub>
      <Sub title="Транспорт и тарифы">
        <DataTable caption="Транспорт и тарифы" columns={vehicleColumns(sources)} rows={reference.vehicles} getRowKey={(v) => v.id} dense />
      </Sub>
      <Sub title="Погодные сценарии">
        <DataTable
          caption="Погодные сценарии"
          columns={weatherColumns(sources)}
          rows={reference.weather_presets}
          getRowKey={(w) => w.id}
          dense
        />
      </Sub>
      <Sub title="Зоны без сотовой связи">
        <DataTable caption="Зоны без сотовой связи" columns={zoneColumns(sources)} rows={reference.comm_zones} getRowKey={(z) => z.id} dense />
      </Sub>
      <p className="type-secondary text-ink-3">Формула расчёта · версия {reference.formula_version}</p>
    </div>
  )
}
