/**
 * Значки, которых нет в lucide-react или которые нарисованы в макете по-своему:
 * транспорт (дрон, автомобиль, вертолёт), статусы (заполненный круг со знаком), навигация.
 * Остальные значки интерфейса — из lucide-react.
 */
import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

function base({ size = 20, ...rest }: IconProps): SVGProps<SVGSVGElement> {
  return { width: size, height: size, 'aria-hidden': true, focusable: false, ...rest }
}

export function DroneIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <circle cx="6" cy="6" r="2.6" />
        <circle cx="18" cy="6" r="2.6" />
        <circle cx="6" cy="18" r="2.6" />
        <circle cx="18" cy="18" r="2.6" />
        <path d="M8 8l8 8M16 8l-8 8" />
      </g>
    </svg>
  )
}

export function CarIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 16v-4l2.2-5h9.6L17 12h3a1 1 0 0 1 1 1v3z" />
        <circle cx="7.5" cy="16.5" r="1.8" />
        <circle cx="16.5" cy="16.5" r="1.8" />
      </g>
    </svg>
  )
}

export function HelicopterIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 6h16M12 6v3" />
        <path d="M5 12h4l2-3h4a4 4 0 0 1 0 8H9l-4-3z" />
        <path d="M9 20h8" />
      </g>
    </svg>
  )
}

export function StatusOkIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" {...base({ size: 14, ...props })}>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path d="M4.8 8.2l2.2 2.2 4.2-4.6" fill="none" stroke="var(--white)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function StatusFailIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" {...base({ size: 14, ...props })}>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" fill="none" stroke="var(--white)" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

export function StatusNoDataIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" {...base({ size: 14, ...props })}>
      <circle cx="8" cy="8" r="7" fill="currentColor" />
      <path
        d="M6.2 6.3a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8"
        fill="none"
        stroke="var(--white)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.6" r="0.95" fill="var(--white)" />
    </svg>
  )
}

export function StatusRiskIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" {...base({ size: 14, ...props })}>
      <path d="M8 1.5l7 12.5H1z" fill="currentColor" strokeLinejoin="round" />
      <path d="M8 6v3.6" stroke="var(--white)" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8" cy="11.8" r="0.9" fill="var(--white)" />
    </svg>
  )
}

// ── Навигация (как в макете) ─────────────────────────────────────────────

export function NavPlanIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="7" />
        <path d="M12 2v5M12 17v5M2 12h5M17 12h5" />
      </g>
    </svg>
  )
}

export function NavOrdersIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <path d="M5 6h14M5 12h14M5 18h14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

export function NavScenariosIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
        <rect x="3.5" y="4" width="7" height="16" rx="1.5" />
        <rect x="13.5" y="4" width="7" height="16" rx="1.5" />
      </g>
    </svg>
  )
}

export function NavMonitorIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <path d="M3 12h4l2.5-6 4 12 2.5-6h5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function NavAboutIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base(props)}>
      <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v6M12 7.5v.2" />
      </g>
    </svg>
  )
}
