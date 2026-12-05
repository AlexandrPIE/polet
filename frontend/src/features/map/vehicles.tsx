/**
 * Векторные модели транспорта на карте (вид сверху, нос — на север): дрон, автомобиль, вертолёт.
 * Поворот по курсу задаёт маркер MapLibre (`rotation`, выравнивание по карте), модель только рисует.
 * Цвета — токены (styles/tokens.css, блок «Модели транспорта»). Винты вращаются CSS-анимацией
 * (map.css, `.polet-model`); при `prefers-reduced-motion` анимация выключается глобально.
 *
 * Это изображение для симуляции, а не телеметрия и не реальный аппарат.
 */
import type { Mode } from '@/shared/ui'

export interface VehicleModelProps {
  mode: Mode
  /** Сторона квадрата модели, px. */
  size: number
  /** `stale` — связь потеряна: модель серая, винты стоят. */
  state?: 'live' | 'stale'
}

export function VehicleModel({ mode, size, state = 'live' }: VehicleModelProps) {
  const Body = BODY[mode]
  return (
    <span aria-hidden className="polet-model" data-mode={mode} data-state={state} style={{ width: size, height: size }}>
      <svg viewBox={VIEWBOX[mode]} width={size} height={size} focusable="false">
        <Body />
      </svg>
    </span>
  )
}

const BODY: Record<Mode, () => React.JSX.Element> = { drone: Drone, car: Car, helicopter: Helicopter }
/** Рамка рисунка: автомобиль узкий, поэтому его рамка теснее — на карте он не теряется рядом с дроном. */
const VIEWBOX: Record<Mode, string> = { drone: '-32 -32 64 64', car: '-28 -28 56 56', helicopter: '-32 -32 64 64' }

/** Двухлопастной винт: лопасть вращается вокруг собственного центра (transform-box: fill-box). */
function Prop({ cx, cy, r, reverse }: { cx: number; cy: number; r: number; reverse?: boolean }) {
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="var(--model-rotor)" stroke="var(--model-rotor-edge)" strokeWidth={0.6} />
      <rect
        className={reverse ? 'polet-spin polet-spin-rev' : 'polet-spin'}
        x={cx - r + 1}
        y={cy - 1.1}
        width={(r - 1) * 2}
        height={2.2}
        rx={1.1}
        fill="var(--model-blade)"
      />
    </>
  )
}

/** Квадрокоптер X-схемы с грузовым отсеком; шеврон у носа показывает направление полёта. */
function Drone() {
  const arm = 16.5
  return (
    <g>
      <path
        d={`M${-arm} ${-arm} L${arm} ${arm} M${arm} ${-arm} L${-arm} ${arm}`}
        stroke="var(--model-dark)"
        strokeWidth={3.6}
        strokeLinecap="round"
      />
      <Prop cx={-arm} cy={-arm} r={11} />
      <Prop cx={arm} cy={-arm} r={11} reverse />
      <Prop cx={-arm} cy={arm} r={11} reverse />
      <Prop cx={arm} cy={arm} r={11} />
      {[
        [-arm, -arm],
        [arm, -arm],
        [-arm, arm],
        [arm, arm],
      ].map(([x, y]) => (
        <circle key={`${x}${y}`} cx={x} cy={y} r={3} fill="var(--model-dark)" stroke="var(--model-drone)" strokeWidth={1} />
      ))}
      {/* корпус */}
      <path d="M-6.5 -11 L6.5 -11 L9 -4 L9 8 L5.5 12 L-5.5 12 L-9 8 L-9 -4 Z" fill="var(--model-drone)" stroke="var(--model-edge)" strokeWidth={0.8} />
      {/* грузовой отсек и аккумулятор */}
      <rect x={-5.5} y={-3} width={11} height={11} fill="var(--model-dark)" opacity={0.7} />
      <path d="M-5.5 2.5 H5.5" stroke="var(--model-drone)" strokeWidth={0.7} opacity={0.8} />
      {/* камера и шеврон курса */}
      <circle cx={0} cy={-7.5} r={1.8} fill="var(--model-light)" />
      <path d="M-4 -15 L0 -19 L4 -15" fill="none" stroke="var(--model-light)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  )
}

/** Полноприводный пикап с грузом в кузове: фары спереди (север), кабина, кузов. */
function Car() {
  return (
    <g>
      {/* колёса */}
      {[
        [-13.2, -19],
        [9.2, -19],
        [-13.2, 9],
        [9.2, 9],
      ].map(([x, y]) => (
        <rect key={`${x}${y}`} x={x} y={y} width={4} height={9} rx={1} fill="var(--model-dark)" />
      ))}
      {/* кузов автомобиля */}
      <path
        d="M-10.5 -22 Q-10.5 -26.5 -6.5 -26.5 L6.5 -26.5 Q10.5 -26.5 10.5 -22 L10.5 23.5 Q10.5 26.5 7.5 26.5 L-7.5 26.5 Q-10.5 26.5 -10.5 23.5 Z"
        fill="var(--model-car)"
        stroke="var(--model-edge)"
        strokeWidth={0.9}
      />
      {/* зеркала */}
      <rect x={-13.4} y={-12.5} width={3} height={2.2} fill="var(--model-car)" stroke="var(--model-edge)" strokeWidth={0.5} />
      <rect x={10.4} y={-12.5} width={3} height={2.2} fill="var(--model-car)" stroke="var(--model-edge)" strokeWidth={0.5} />
      {/* капот */}
      <path d="M-6 -25 V-15 M6 -25 V-15" stroke="var(--model-edge)" strokeWidth={0.7} opacity={0.6} />
      {/* лобовое стекло, крыша, заднее стекло */}
      <path d="M-9 -14 L9 -14 L7.8 -7.5 L-7.8 -7.5 Z" fill="var(--model-glass-dark)" />
      <rect x={-7.8} y={-7.5} width={15.6} height={9.5} fill="var(--model-car-roof)" />
      <path d="M-7.8 2 L7.8 2 L8.6 4.5 L-8.6 4.5 Z" fill="var(--model-glass-dark)" />
      {/* кузов пикапа с грузом */}
      <rect x={-8.8} y={6.5} width={17.6} height={18} fill="var(--model-dark)" stroke="var(--model-car-roof)" strokeWidth={0.8} />
      <rect x={-5} y={9.5} width={10} height={8.5} fill="var(--model-cargo)" stroke="var(--model-cargo-edge)" strokeWidth={0.8} />
      <path d="M-5 13.75 H5 M0 9.5 V18" stroke="var(--model-cargo-edge)" strokeWidth={0.6} />
      {/* фары */}
      <rect x={-9} y={-26.2} width={4.2} height={1.8} fill="var(--model-light)" />
      <rect x={4.8} y={-26.2} width={4.2} height={1.8} fill="var(--model-light)" />
    </g>
  )
}

/** Лёгкий вертолёт: фюзеляж с остеклением кабины, хвостовая балка, полозья, несущий и рулевой винты. */
function Helicopter() {
  return (
    <g>
      {/* полозья */}
      <path d="M-8.5 -13 V11 M8.5 -13 V11 M-8.5 -7 H-6 M8.5 -7 H6 M-8.5 6 H-6 M8.5 6 H6" stroke="var(--model-dark)" strokeWidth={1.6} strokeLinecap="round" />
      {/* хвостовая балка, стабилизатор, киль */}
      <path d="M-2.2 5 L2.2 5 L1.3 27 L-1.3 27 Z" fill="var(--model-heli)" stroke="var(--model-edge)" strokeWidth={0.7} />
      <rect x={-7} y={18} width={14} height={2.6} fill="var(--model-heli)" stroke="var(--model-edge)" strokeWidth={0.6} />
      <rect x={-1.5} y={25} width={3} height={5.5} fill="var(--model-heli)" stroke="var(--model-edge)" strokeWidth={0.6} />
      {/* рулевой винт: сбоку, ось горизонтальна — сверху виден как узкий диск */}
      <ellipse cx={3.6} cy={27.5} rx={1} ry={4.6} fill="var(--model-rotor)" stroke="var(--model-rotor-edge)" strokeWidth={0.5} />
      {/* фюзеляж и кабина */}
      <path d="M0 -21 C7 -21 9 -13 9 -5 C9 3.5 6 8 0 9 C-6 8 -9 3.5 -9 -5 C-9 -13 -7 -21 0 -21 Z" fill="var(--model-heli)" stroke="var(--model-edge)" strokeWidth={0.9} />
      <path d="M0 -20 C5.2 -20 7.2 -15 7.2 -10.5 L-7.2 -10.5 C-7.2 -15 -5.2 -20 0 -20 Z" fill="var(--model-glass)" opacity={0.9} />
      <rect x={-4} y={-4} width={8} height={9} rx={2} fill="var(--model-dark)" opacity={0.4} />
      {/* несущий винт */}
      <circle r={29} fill="var(--model-rotor)" stroke="var(--model-rotor-edge)" strokeWidth={0.6} />
      <g className="polet-spin polet-spin-slow">
        <rect x={-29} y={-1.3} width={58} height={2.6} rx={1.3} fill="var(--model-blade)" />
        <rect x={-1.3} y={-29} width={2.6} height={58} rx={1.3} fill="var(--model-blade)" />
      </g>
      <circle r={2.6} fill="var(--model-dark)" stroke="var(--model-heli)" strokeWidth={0.8} />
    </g>
  )
}
