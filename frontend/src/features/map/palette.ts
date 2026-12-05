/**
 * Палитра карты — значения токенов DESIGN §5.2 (styles/tokens.css), прочитанные из CSS.
 * Стиль MapLibre и наши слои принимают цвета строками, поэтому мы читаем их из `:root`,
 * а не вписываем второй раз: единственный источник цветов — tokens.css.
 */
export const PALETTE_TOKENS = {
  land: '--map-land',
  wood: '--map-wood',
  water: '--map-water',
  waterLine: '--map-water-line',
  road: '--map-road',
  roadMajor: '--map-road-major',
  shade: '--map-shade',
  light: '--map-light',
  label: '--map-label',
  labelHalo: '--map-label-halo',
  skyTop: '--map-sky-top',
  skyHorizon: '--map-sky-horizon',
  routeLine: '--map-route-line',
  routeInactive: '--map-route-inactive',
  zoneFill: '--map-zone-fill',
  zoneHatch: '--map-zone-hatch',
  zoneLine: '--map-zone-line',
  groundShadow: '--map-ground-shadow',
  modeDrone: '--mode-drone',
  modeCar: '--mode-car',
  modeHeli: '--mode-heli',
  blue: '--blue',
  blueBright: '--blue-bright',
  gray900: '--gray-900',
  white: '--white',
} as const

export type MapPalette = Record<keyof typeof PALETTE_TOKENS, string>

/**
 * Читает палитру из CSS-переменных. `read` подменяется в тестах.
 * Отсутствующий токен — ошибка сборки стилей, а не повод подставить «какой-нибудь» цвет:
 * такой токен возвращается пустой строкой, и MapLibre сообщит о нём при проверке стиля.
 */
export function readMapPalette(read: (name: string) => string = cssVar): MapPalette {
  const out = {} as MapPalette
  for (const [key, token] of Object.entries(PALETTE_TOKENS) as [keyof MapPalette, string][]) {
    out[key] = read(token).trim()
  }
  return out
}

function cssVar(name: string): string {
  if (typeof document === 'undefined') return ''
  return getComputedStyle(document.documentElement).getPropertyValue(name)
}
