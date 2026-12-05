/**
 * HTML-маркеры карты (DESIGN §4.2). У точек — настоящие кнопки с именем; на клавиатуре фокус
 * доходит до них после панелей, а текстовая альтернатива — список точек в блоке А/Б и таблица точек.
 */
import { Zap } from 'lucide-react'
import type { Ref } from 'react'
import type { Point } from '@/api/queries'
import { cn } from '@/shared/lib/cn'
import { MODE_NAME, ModeIcon, type Mode } from '@/shared/ui'
import type { LabelSide } from './labels'
import type { PlannedMarkerSpec, PointClickMode, VehicleMarkerSpec } from './scene'

/** Короткая подпись точки на карте: «Северная», «База снабжения». */
export function shortPointName(p: Pick<Point, 'name' | 'role'>): string {
  if (p.role === 'base') return 'База снабжения'
  const m = /«([^»]+)»/.exec(p.name)
  return m?.[1] ?? p.name
}

function pointLabel(p: Point, count: number | null, endpoint: 'origin' | 'destination' | null): string {
  const parts = [p.name]
  if (endpoint === 'origin') parts.push('пункт отправления')
  if (endpoint === 'destination') parts.push('пункт назначения')
  if (count !== null) parts.push(`открытых заявок: ${count}`)
  return parts.join(', ')
}

const ACTION_HINT: Record<PointClickMode, string | undefined> = {
  destination: 'Назначить пунктом назначения',
  queueFilter: 'Показать заявки этой точки; повторное нажатие снимает фильтр',
  none: undefined,
}

export function PointMarker({
  point,
  endpoint,
  highlighted,
  count,
  active,
  clickMode,
  onClick,
}: {
  point: Point
  endpoint: 'origin' | 'destination' | null
  highlighted: boolean
  count: number | null
  active: boolean
  clickMode: PointClickMode
  onClick: ((pointId: string) => void) | null
}) {
  const isBase = point.role === 'base'
  const interactive = clickMode !== 'none' && onClick !== null
  const label = pointLabel(point, count, endpoint)
  const body = (
    <>
      <span
        aria-hidden
        className="polet-pt-dot"
        data-role={point.role}
        data-endpoint={endpoint ?? undefined}
        data-highlighted={highlighted || undefined}
      >
        {isBase ? 'А' : null}
      </span>
      {count !== null && count > 0 ? (
        <span aria-hidden className="polet-pt-count">
          {count}
        </span>
      ) : null}
      {point.charging === 'yes' || point.charging === 'unknown' ? (
        <span aria-hidden className="polet-pt-charge" data-charging={point.charging}>
          <Zap className="size-2.5" strokeWidth={2.6} />
          {point.charging === 'unknown' ? <span className="polet-pt-charge-q">?</span> : null}
        </span>
      ) : null}
      <span aria-hidden className="polet-pt-label glass-dark" data-endpoint={endpoint ?? undefined}>
        {shortPointName(point)}
      </span>
    </>
  )
  if (!interactive) {
    return (
      <span role="img" aria-label={label} className="polet-pt" data-endpoint={endpoint ?? undefined}>
        {body}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={cn('polet-pt focus-ring')}
      data-endpoint={endpoint ?? undefined}
      aria-label={label}
      aria-description={ACTION_HINT[clickMode]}
      aria-pressed={clickMode === 'queueFilter' ? active : undefined}
      data-active={active || undefined}
      onClick={(e) => {
        e.stopPropagation()
        onClick(point.id)
      }}
    >
      {body}
    </button>
  )
}

/** Маркер прорисовки маршрута: значок транспорта в белом круге с синим кольцом. */
export function RouteVehicleMarker({ mode }: { mode: Mode }) {
  return (
    <span role="img" aria-label={`${MODE_NAME[mode]} на маршруте`} className="polet-vehicle" data-size="s">
      <ModeIcon mode={mode} size={16} />
    </span>
  )
}

/**
 * Маркер транспорта в мониторинге: актуальный или устаревший (связь потеряна).
 * Подпись — слева от маркера; у края свободной области или над легендой карта переносит её направо (`labelSide`).
 */
export function VehicleMarker({
  spec,
  labelSide = 'left',
  labelRef,
}: {
  spec: VehicleMarkerSpec
  labelSide?: LabelSide
  labelRef?: Ref<HTMLSpanElement>
}) {
  return (
    <span
      role="img"
      aria-label={`${MODE_NAME[spec.mode]}${spec.state === 'stale' ? ', последняя полученная позиция' : ''}${spec.label ? `, ${spec.label}` : ''}`}
      className="polet-vehicle"
      data-state={spec.state}
    >
      <ModeIcon mode={spec.mode} size={18} />
      {spec.label ? (
        <span ref={labelRef} className="polet-marker-label glass-dark" data-side={labelSide}>
          {spec.label}
        </span>
      ) : null}
    </span>
  )
}

/** Расчётное положение по плану: контур без заливки, подпись «по плану · расчёт, не телеметрия» (по умолчанию справа). */
export function PlannedMarker({
  spec,
  labelSide = 'right',
  labelRef,
}: {
  spec: PlannedMarkerSpec
  labelSide?: LabelSide
  labelRef?: Ref<HTMLSpanElement>
}) {
  const label = spec.label ?? 'по плану · расчёт, не телеметрия'
  return (
    <span role="img" aria-label={`Расчётное положение: ${label}`} className="polet-planned">
      <span ref={labelRef} className="polet-marker-label polet-planned-label glass-dark" data-side={labelSide}>
        {label}
      </span>
    </span>
  )
}

/**
 * Подпись ветки маршрута дрона. Выбранная — синяя, другая — серая; у прямой ветки через зону без связи — риск.
 * `onChoose` — нажатие выбирает ветку (только у невыбранной и только там, где выбор можно менять).
 */
export function BranchLabel({
  title,
  distance,
  risk,
  active,
  onChoose,
}: {
  title: string
  distance: string
  risk: string | null
  active: boolean
  onChoose: (() => void) | null
}) {
  const body = (
    <>
      <span className="polet-branch-title">{title}</span>
      <span className="polet-branch-distance">{distance}</span>
      {risk ? <span className="polet-branch-risk">{risk}</span> : null}
    </>
  )
  const cls = `polet-branch glass-dark${active ? ' is-active' : ''}`
  if (onChoose && !active) {
    return (
      <button type="button" className={cls} onClick={onChoose} aria-label={`Выбрать маршрут: ${title}, ${distance}${risk ? `, ${risk}` : ''}`}>
        {body}
      </button>
    )
  }
  return (
    <span role="img" className={cls} aria-label={`${active ? 'Выбранный маршрут' : 'Другой маршрут'}: ${title}, ${distance}${risk ? `, ${risk}` : ''}`}>
      {body}
    </span>
  )
}

/** Подпись модельной зоны без связи. */
export function ZoneLabel() {
  return <span className="polet-zone-label">нет связи · модель</span>
}
