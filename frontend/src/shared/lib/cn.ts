/** Склейка классов: пропускает false, null, undefined и пустые строки. */
export function cn(...parts: Array<string | false | null | undefined | 0>): string {
  return parts.filter(Boolean).join(' ')
}
