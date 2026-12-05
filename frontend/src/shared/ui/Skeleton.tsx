import { cn } from '@/shared/lib/cn'

/** Скелетон загрузки: место под содержимое не прыгает. Для диктора — aria-busy у контейнера. */
export function Skeleton({ className, rounded = 'field' }: { className?: string; rounded?: 'field' | 'card' | 'pill' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'block animate-[polet-shimmer_1.4s_linear_infinite] bg-skeleton',
        'bg-[linear-gradient(90deg,transparent_0%,var(--skeleton-shine)_50%,transparent_100%)] bg-size-[200%_100%] bg-no-repeat',
        rounded === 'field' ? 'rounded-field' : rounded === 'card' ? 'rounded-card' : 'rounded-pill',
        className,
      )}
    />
  )
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden className={cn('grid gap-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn('h-3.5', i === lines - 1 ? 'w-2/3' : 'w-full')} rounded="pill" />
      ))}
    </span>
  )
}
