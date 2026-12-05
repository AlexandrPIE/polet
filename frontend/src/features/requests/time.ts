/**
 * Время в форме заявки (ARCHITECTURE §4, §15.2).
 *
 * Моменты заявок — строки ISO 8601 со смещением сценария (`+09:00`). Форма показывает и принимает
 * время ЧЧ:ММ и дату ГГГГ-ММ-ДД по смещению из строки: строки разбираются как текст, без `new Date()`,
 * поэтому часовой пояс браузера ни на что не влияет. Арифметики со временем здесь нет — только
 * разбор, сборка строки и сравнение двух моментов с одним смещением.
 */

const ISO_AT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

export interface AtParts {
  /** ГГГГ-ММ-ДД */
  date: string
  /** ЧЧ:ММ */
  time: string
}

/** «2026-12-07T09:40:00+09:00» → `{ date: '2026-12-07', time: '09:40' }` (по смещению из строки). */
export function splitAt(value: string | null | undefined): AtParts | null {
  if (typeof value !== 'string') return null
  const m = ISO_AT.exec(value.trim())
  if (!m) return null
  const [, y, mo, d, h, mi] = m
  return { date: `${y}-${mo}-${d}`, time: `${h}:${mi}` }
}

/**
 * Ввод времени → «ЧЧ:ММ» или `null`, если это не время суток.
 * Принимает «9:05», «09:05», «09.05», «0905», «9».
 */
export function normalizeTimeInput(raw: string): string | null {
  const s = raw.trim().replace(/[.,-]/g, ':')
  let h: number
  let m: number
  let match = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (match) {
    h = Number(match[1])
    m = Number(match[2])
  } else if ((match = /^(\d{2})(\d{2})$/.exec(s))) {
    h = Number(match[1])
    m = Number(match[2])
  } else if ((match = /^(\d{1,2})$/.exec(s))) {
    h = Number(match[1])
    m = 0
  } else {
    return null
  }
  if (h > 23 || m > 59) return null
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** Дата ГГГГ-ММ-ДД существует в календаре. */
export function isValidDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || d < 1) return false
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return d <= days[mo - 1]!
}

/** Смещение в минутах → «+09:00». */
export function offsetString(offsetMin: number): string {
  const sign = offsetMin < 0 ? '-' : '+'
  const abs = Math.abs(Math.trunc(offsetMin))
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
}

/** Подпись поля: 540 → «местное время, UTC+9». */
export function localTimeCaption(offsetMin: number): string {
  const sign = offsetMin < 0 ? '−' : '+'
  const abs = Math.abs(Math.trunc(offsetMin))
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return `местное время, UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`
}

/**
 * Дата и время формы → момент ISO со смещением сценария: («2026-12-07», «9:40», 540) →
 * «2026-12-07T09:40:00+09:00». Неверный ввод — `null`.
 */
export function buildAt(date: string, time: string, offsetMin: number): string | null {
  const t = normalizeTimeInput(time)
  if (!t || !isValidDate(date)) return null
  return `${date.trim()}T${t}:00${offsetString(offsetMin)}`
}

/** Ключ для сравнения моментов с одинаковым смещением: «2026-12-07T09:40». */
function wallKey(value: string | null | undefined): string | null {
  const p = splitAt(value)
  return p ? `${p.date}T${p.time}` : null
}

/**
 * `a` позже `b` (оба — моменты сценария с одним смещением `+09:00`, как их отдаёт сервер).
 * Нельзя сравнить — `null`.
 */
export function isLaterAt(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const ka = wallKey(a)
  const kb = wallKey(b)
  if (ka === null || kb === null) return null
  return ka > kb
}

/** Два момента приходятся на одну дату (по смещению из строки). */
export function sameDateAt(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = splitAt(a)
  const pb = splitAt(b)
  return pa !== null && pb !== null && pa.date === pb.date
}
