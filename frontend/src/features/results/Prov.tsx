/**
 * Метка происхождения по объекту `Provenance` контракта: тип, название источника из справочника,
 * дата и пояснение — в подсказке (DESIGN §6 `ProvenanceTag`).
 */
import { ProvenanceTag } from '@/shared/ui'
import type { Provenance, ProvenanceMap, Source } from './labels'

export function Prov({
  value,
  sources,
  fallback = 'synthetic',
  className,
}: {
  /** `undefined` — значение ещё не рассчитано: метка по умолчанию (`fallback`). */
  value: Provenance | null | undefined
  sources?: readonly Source[] | null
  fallback?: Provenance['kind'] | null
  className?: string
}) {
  if (!value) return fallback ? <ProvenanceTag kind={fallback} className={className} /> : null
  const source = value.source_id ? sources?.find((s) => s.id === value.source_id) : undefined
  return (
    <ProvenanceTag
      kind={value.kind}
      source={value.kind === 'verified' ? shortSource(source?.name ?? value.source_id ?? undefined) : source?.name}
      asOf={value.as_of ?? (value.kind === 'verified' ? source?.as_of : null)}
      note={value.note}
      className={className}
    />
  )
}

/** «OpenStreetMap», «OSRM demo server» (дороги OSM) → «OSM» в узкой метке; остальные названия как есть. */
function shortSource(name: string | undefined): string | undefined {
  if (!name) return undefined
  if (/openstreetmap|osrm|\bosm\b/i.test(name)) return 'OSM'
  return name
}

/** Происхождение по пути из `resolved.provenance_map`. */
export function provAt(map: ProvenanceMap | null | undefined, path: string): Provenance | null {
  return map?.[path] ?? null
}
