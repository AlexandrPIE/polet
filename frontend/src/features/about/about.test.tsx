// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Reference } from '@/api/queries'
import { TooltipProvider } from '@/shared/ui'
import { ProvenanceTables } from './DataProvenance'
import { DemoReset } from './DemoReset'

const synthetic = { kind: 'synthetic', source_id: 'polet-model', note: 'Модель', as_of: null } as const
const osm = { kind: 'verified', source_id: 'osm', note: null, as_of: '2026-12-05' } as const

const reference = {
  formula_version: '1.0.0',
  points: [
    {
      id: 'base',
      name: 'База снабжения и лаборатория (условная)',
      role: 'base',
      has_lab: true,
      lat: 60.358604,
      lon: 111.772751,
      pad: 'yes',
      charging: 'yes',
      coverage_known: true,
      anchor: { description: 'район вахтового посёлка', provenance: osm },
      provenance: synthetic,
    },
    {
      id: 'pad-west',
      name: 'Площадка «Западная»',
      role: 'site',
      has_lab: false,
      lat: 60.306589,
      lon: 111.504793,
      pad: 'unknown',
      charging: 'no',
      coverage_known: true,
      anchor: { description: 'кустовая площадка', provenance: osm },
      provenance: synthetic,
    },
  ],
  vehicles: [
    {
      id: 'heli-mi8',
      mode: 'helicopter',
      name: 'Вертолёт класса Ми-8',
      payload_kg: 4000,
      speed_kmh: 200,
      range_km: null,
      reserve_factor: null,
      prep_min: 45,
      unload_min: 10,
      load_min: 10,
      handover_min: 10,
      service_min: 30,
      site_charge_min: null,
      tariffs: { fixed_rub: 20000, per_km_rub: 0, per_hour_rub: null },
      weather_limits: null,
      provenance: synthetic,
      tariffs_provenance: { ...synthetic, source_id: 'team-costs-synthetic' },
    },
  ],
  weather_presets: [
    {
      id: 'favorable',
      name: 'Благоприятный',
      weather: {
        preset: 'favorable',
        temperature_c: -12,
        wind_ms: 4,
        precipitation: 'none',
        visibility_m: 10000,
        factors: { drone_speed: 1, drone_range: 1, car_speed: 1, helicopter_speed: 1 },
      },
      provenance: synthetic,
    },
  ],
  comm_zones: [
    {
      id: 'zone-1',
      name: 'Модельная зона без связи № 1',
      center_lat: 60.4205,
      center_lon: 111.769,
      radius_m: 1800,
      kind: 'no_coverage',
      geometry: { type: 'Polygon', coordinates: [] },
      provenance: synthetic,
    },
  ],
  cargo_presets: [],
  defaults: {},
  sources: [
    {
      id: 'osm',
      name: 'OpenStreetMap',
      category: 'geodata',
      kind: 'verified',
      url: 'https://www.openstreetmap.org/copyright',
      license: 'ODbL 1.0',
      as_of: '2026-12-05',
      used_for: 'Координаты ориентиров',
    },
    {
      id: 'case-materials',
      name: 'Материалы кейса',
      category: 'case',
      kind: 'unknown',
      url: null,
      license: null,
      as_of: null,
      used_for: 'Постановка задачи',
    },
  ],
  units: [],
} as unknown as Reference

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Происхождение данных', () => {
  it('у каждого значения справочника и у каждого источника — метка происхождения', () => {
    wrap(<ProvenanceTables reference={reference} />)

    const table = (caption: string) => screen.getByRole('table', { name: caption })
    const rows = (caption: string) => within(table(caption)).getAllByRole('row').slice(1)
    const tags = (row: HTMLElement) =>
      within(row).queryAllByLabelText(/^(Подтверждённые данные|Модельное значение|Введено пользователем|Данных нет)/)

    // источники: тип у каждого
    for (const r of rows('Источники данных')) expect(tags(r)).toHaveLength(1)
    // точки: координаты (OSM) и роль/инфраструктура (модель)
    for (const r of rows('Точки')) {
      expect(within(r).getByLabelText('Подтверждённые данные: OSM')).toBeTruthy()
      expect(within(r).getByLabelText('Модельное значение')).toBeTruthy()
    }
    // транспорт: характеристики и тарифы
    for (const r of rows('Транспорт и тарифы')) expect(tags(r)).toHaveLength(2)
    for (const r of rows('Погодные сценарии')) expect(tags(r)).toHaveLength(1)
    for (const r of rows('Зоны без сотовой связи')) expect(tags(r)).toHaveLength(1)
  })

  it('отсутствующее значение — «Нет данных», заданный ноль — число', () => {
    wrap(<ProvenanceTables reference={reference} />)
    const heli = within(screen.getByRole('table', { name: 'Транспорт и тарифы' })).getAllByRole('row')[1]!
    expect(within(heli).getByText(/^0\s₽\/км$/)).toBeTruthy()
    expect(within(heli).getByText('Нет данных')).toBeTruthy()
    const caseRow = within(screen.getByRole('table', { name: 'Источники данных' })).getAllByRole('row')[2]!
    expect(within(caseRow).getAllByText(/Нет данных/).length).toBeGreaterThanOrEqual(2)
  })
})

describe('Сброс демо-данных', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: 'not_implemented', message: 'Операция ещё не реализована', fields: [] } }),
          { status: 501, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
  })

  it('с подтверждением; ответ 501 — «Сброс пока недоступен», страница работает', async () => {
    wrap(<DemoReset />)
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить демо-данные' }))
    expect(screen.getByText('Сбросить демо-данные?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
    expect(await screen.findByText('Сброс пока недоступен.')).toBeTruthy()
    // действие снова доступно
    expect(screen.getByRole('button', { name: 'Сбросить демо-данные' })).toBeTruthy()
  })

  it('«Отмена» ничего не отправляет', () => {
    wrap(<DemoReset />)
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить демо-данные' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(fetch).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Сбросить демо-данные' })).toBeTruthy()
  })
})
