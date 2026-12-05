/**
 * СЛОТ КАРТЫ — ЗАГЛУШКА до задачи T1C.
 *
 * AppShell рендерит `<MapStage />` во весь экран под всеми панелями (z-0) и не размонтирует его
 * при смене маршрута. T1C заменяет содержимое этого файла картой MapLibre, сохранив имя экспорта.
 *
 * Что нужно карте от оболочки:
 *  - отступы камеры под закреплённые панели:
 *      import { subscribeCameraPadding, useCameraPadding } from '@/features/workspace/panels'
 *      subscribeCameraPadding((p) => map.easeTo({ padding: p, duration: motionDuration(DURATION.camera) }))
 *    (peek их не меняет; изменение размера окна — меняет);
 *  - элементы свободной области — через слоты оболочки:
 *      import { Slot } from '@/app/shell'
 *      <Slot name="mapTop">блок А/Б и метка «Симуляция · точки условные»</Slot>
 *      <Slot name="mapControls">…</Slot> <Slot name="mapLegend">…</Slot> <Slot name="mapHud">…</Slot>
 *      <Slot name="mapAttribution">© OpenStreetMap contributors …</Slot>
 *  - prefers-reduced-motion: `useReducedMotion()` / `motionDuration()` из '@/shared/lib/motion'.
 *
 * Заглушка повторяет сцену макета (небо, хребты, дымка, рельеф) — чтобы было видно стекло.
 * В разработке `?map=light` включает светлый фон для проверки читаемости текста на стекле.
 */
import { useLocation } from 'react-router'

export function MapStage() {
  const { search } = useLocation()
  const light = import.meta.env.DEV && new URLSearchParams(search).get('map') === 'light'
  return <MapStub tone={light ? 'light' : 'dark'} />
}

export function MapStub({ tone = 'dark' }: { tone?: 'dark' | 'light' }) {
  if (tone === 'light') {
    return (
      <div
        aria-hidden
        className="h-full w-full"
        style={{
          background:
            'radial-gradient(60% 40% at 30% 60%, var(--white), transparent), linear-gradient(180deg, var(--map-stub-light-lo), var(--map-stub-light-hi) 40%, var(--gray-100))',
        }}
      />
    )
  }
  return (
    <svg aria-hidden className="h-full w-full" viewBox="0 0 1366 768" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="stub-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--map-sky-top)' }} />
          <stop offset="1" style={{ stopColor: 'var(--map-sky-horizon)' }} />
        </linearGradient>
        <linearGradient id="stub-ground" x1="0" y1="0" x2="0" y2="1">
          <stop offset=".2" style={{ stopColor: 'var(--map-stub-ground-hi)' }} />
          <stop offset=".55" style={{ stopColor: 'var(--map-land)' }} />
          <stop offset="1" style={{ stopColor: 'var(--map-stub-ground-lo)' }} />
        </linearGradient>
        <linearGradient id="stub-haze" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--map-stub-haze)', stopOpacity: 0 }} />
          <stop offset=".35" style={{ stopColor: 'var(--map-stub-haze)' }} />
          <stop offset="1" style={{ stopColor: 'var(--map-stub-haze)', stopOpacity: 0 }} />
        </linearGradient>
        <radialGradient id="stub-lit">
          <stop offset="0" style={{ stopColor: 'var(--map-stub-lit)' }} />
          <stop offset="1" style={{ stopColor: 'var(--map-stub-lit)', stopOpacity: 0 }} />
        </radialGradient>
        <radialGradient id="stub-dark">
          <stop offset="0" style={{ stopColor: 'var(--map-stub-dark)' }} />
          <stop offset="1" style={{ stopColor: 'var(--map-stub-dark)', stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      <rect width="1366" height="768" fill="url(#stub-ground)" />
      <rect width="1366" height="178" fill="url(#stub-sky)" />
      <path
        d="M0 178V150C90 134 160 152 240 140s150-20 240-2 150-10 250 2 160-24 260-6 150-10 250 4 126-10 126-10v50z"
        style={{ fill: 'var(--map-stub-ridge-far)' }}
      />
      <path
        d="M0 214C120 176 230 200 350 182s220-14 340 8 220-20 350-4 220-18 326-2v60H0z"
        style={{ fill: 'var(--map-stub-ridge-mid)' }}
      />
      <path
        d="M0 262C140 226 270 250 410 232s240-16 380 10 260-26 400-4 176-14 176-14v100H0z"
        style={{ fill: 'var(--map-stub-ridge-near)' }}
      />
      <rect y="120" width="1366" height="190" fill="url(#stub-haze)" />
      <ellipse cx="330" cy="420" rx="260" ry="80" fill="url(#stub-lit)" />
      <ellipse cx="420" cy="500" rx="250" ry="70" fill="url(#stub-dark)" />
      <ellipse cx="930" cy="390" rx="300" ry="76" fill="url(#stub-lit)" />
      <ellipse cx="1040" cy="470" rx="290" ry="72" fill="url(#stub-dark)" />
      <ellipse cx="640" cy="590" rx="340" ry="90" fill="url(#stub-lit)" />
      <ellipse cx="760" cy="700" rx="380" ry="80" fill="url(#stub-dark)" />
      <ellipse cx="180" cy="640" rx="260" ry="80" fill="url(#stub-lit)" />
      <ellipse cx="1220" cy="640" rx="260" ry="84" fill="url(#stub-lit)" />
      <path
        d="M0 300C200 280 380 320 600 296s420-30 766 4M0 352c220-26 420 24 660-4s420-22 706 10M0 420c240-30 460 30 700-6s420-20 666 14M0 510c260-34 480 36 740-8s400-22 626 18M0 630c280-40 520 40 780-10s380-24 586 20"
        fill="none"
        strokeWidth="1"
        style={{ stroke: 'var(--map-stub-contour)' }}
      />
      <path
        d="M560 232c34 70-44 126-10 214s110 120 70 214-80 80-50 130"
        fill="none"
        strokeWidth="9"
        strokeLinecap="round"
        style={{ stroke: 'var(--map-stub-river)' }}
      />
      <path
        d="M560 232c34 70-44 126-10 214s110 120 70 214-80 80-50 130"
        fill="none"
        strokeWidth="1.4"
        strokeOpacity=".8"
        style={{ stroke: 'var(--map-stub-river-line)' }}
      />
    </svg>
  )
}
