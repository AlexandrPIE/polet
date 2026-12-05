/**
 * Атрибуция активных источников (ARCHITECTURE §13.3): штатный элемент MapLibre оказался бы под панелями,
 * поэтому он отключён, а тексты выводятся здесь — в свободной области карты, над нижним листом.
 * Убирать атрибуцию нельзя.
 */
import { useShallow } from 'zustand/react/shallow'
import { attributionFor, type MapSources } from '../config'
import { useMapRuntime } from '../runtime'

export function MapAttribution({ sources }: { sources: MapSources }) {
  const { basemap, terrain, satellite, webgl } = useMapRuntime(
    useShallow((s) => ({ basemap: s.basemap, terrain: s.terrain, satellite: s.satellite, webgl: s.webgl })),
  )
  const items = attributionFor(sources, {
    basemap: webgl && basemap !== 'failed',
    terrain: webgl && terrain !== 'failed',
    satellite: webgl && satellite,
  })
  return (
    <p aria-label="Источники карты" className="flex w-fit max-w-full flex-wrap gap-x-1.5">
      {items.map((item, i) => (
        <span key={item.id} className="whitespace-nowrap">
          {i > 0 ? <span aria-hidden>· </span> : null}
          <a href={item.href} target="_blank" rel="noreferrer" className="rounded-[3px] hover:text-map-label-strong hover:underline focus-ring">
            {item.text}
          </a>
        </span>
      ))}
    </p>
  )
}
