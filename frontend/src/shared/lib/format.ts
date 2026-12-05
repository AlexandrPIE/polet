/**
 * ЕДИНСТВЕННОЕ место форматирования значений для интерфейса (CLAUDE.md, ARCHITECTURE §4).
 *
 * - Вход — величины в единицах API: метры, секунды, кг, рубли; ставки — ₽/мин и т. п.
 * - `null`, `undefined`, `NaN`, бесконечность → «Нет данных». Никогда не «0» и не прочерк.
 * - Десятичный разделитель — запятая; разряды и пробел перед единицей — неразрывные (U+00A0).
 * - Минус — типографский «−» (U+2212).
 * - Округление — только здесь, при отображении.
 * - Формулы расчёта (время, стоимость, простой) здесь не живут: только перевод в строку.
 */

export const NBSP = ' '
export const MINUS = '−'
export const NO_DATA = 'Нет данных'

type Maybe = number | null | undefined

export function isPresent(value: Maybe): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function roundTo(value: number, digits: number): number {
  const f = 10 ** digits
  return Math.round((value + Math.sign(value) * Number.EPSILON) * f) / f
}

export interface NumberFormatOptions {
  /** Максимум знаков после запятой (лишние нули отбрасываются). По умолчанию 0. */
  maxFraction?: number
  /** Минимум знаков после запятой. По умолчанию 0. */
  minFraction?: number
  /** Показывать «+» у положительных чисел. */
  signed?: boolean
}

/** «8 115», «11,2», «−3,5». Без единицы. `null` → «Нет данных». */
export function formatNumber(value: Maybe, options: NumberFormatOptions = {}): string {
  if (!isPresent(value)) return NO_DATA
  const { maxFraction = 0, minFraction = 0, signed = false } = options
  const max = Math.max(maxFraction, minFraction)
  let rounded = roundTo(value, max)
  if (Object.is(rounded, -0)) rounded = 0
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  let [intPart = '0', fracPart = ''] = abs.toFixed(max).split('.')
  fracPart = fracPart.replace(/0+$/, '')
  if (fracPart.length < minFraction) fracPart = fracPart.padEnd(minFraction, '0')
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)
  const body = fracPart ? `${grouped},${fracPart}` : grouped
  const sign = negative ? MINUS : signed && rounded > 0 ? '+' : ''
  return sign + body
}

function withUnit(value: Maybe, unit: string, options?: NumberFormatOptions): string {
  if (!isPresent(value)) return NO_DATA
  return `${formatNumber(value, options)}${NBSP}${unit}`
}

// ── Деньги ────────────────────────────────────────────────────────────────

/** Рубли целыми: «8 115 ₽», «−157 072 ₽». */
export function formatRub(rub: Maybe, options: { signed?: boolean } = {}): string {
  return withUnit(rub, '₽', { signed: options.signed })
}

/** Надбавка со знаком через пробел: «+ 160 000 ₽», «− 50 000 ₽»; ноль после округления — «+ 0 ₽». */
export function formatRubDelta(rub: Maybe): string {
  if (!isPresent(rub)) return NO_DATA
  const negative = rub < 0 && Math.round(rub) !== 0
  return `${negative ? MINUS : '+'}${NBSP}${formatRub(Math.abs(rub))}`
}

/** Ставка простоя: «10 000 ₽/мин». Порог безубыточности показывается целыми рублями: `{ maxFraction: 0 }`. */
export function formatRubPerMin(rate: Maybe, options: { maxFraction?: number } = {}): string {
  return withUnit(rate, '₽/мин', { maxFraction: options.maxFraction ?? 2 })
}

/** Тарифы: «35 ₽/км», «120 000 ₽/ч», «1 500 ₽/вылет». */
export function formatTariff(value: Maybe, per: 'км' | 'ч' | 'вылет' | 'мин'): string {
  return withUnit(value, `₽/${per}`, { maxFraction: 2 })
}

// ── Время ─────────────────────────────────────────────────────────────────

/**
 * Длительность из секунд: «46 мин», «1 ч 12 мин», «2 ч», «0 мин», «< 1 мин».
 * Округление до минуты.
 */
export function formatDuration(seconds: Maybe): string {
  if (!isPresent(seconds)) return NO_DATA
  const negative = seconds < 0
  const abs = Math.abs(seconds)
  const totalMin = Math.round(abs / 60)
  if (totalMin === 0) return abs === 0 ? `0${NBSP}мин` : `<${NBSP}1${NBSP}мин`
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  const parts: string[] = []
  if (h > 0) parts.push(`${formatNumber(h)}${NBSP}ч`)
  if (m > 0 || h === 0) parts.push(`${m}${NBSP}мин`)
  return (negative ? MINUS : '') + parts.join(NBSP)
}

/** Целые минуты (минуты простоя приходят уже округлёнными, §7.6): «28 мин». */
export function formatMinutes(minutes: Maybe): string {
  return withUnit(minutes, 'мин', { maxFraction: 1 })
}

/** Часы ввода: «2 ч», «1,5 ч». */
export function formatHours(hours: Maybe): string {
  return withUnit(hours, 'ч', { maxFraction: 2 })
}

/** Возраст сигнала: «38 с», «2 мин 05 с», «1 ч 03 мин». */
export function formatAge(seconds: Maybe): string {
  if (!isPresent(seconds)) return NO_DATA
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}${NBSP}с`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}${NBSP}мин${NBSP}${String(s % 60).padStart(2, '0')}${NBSP}с`
  return `${Math.floor(m / 60)}${NBSP}ч${NBSP}${String(m % 60).padStart(2, '0')}${NBSP}мин`
}

/**
 * Модельное время симуляции от начала: «00:17:20» (с секундами) или «00:17» (часы:минуты).
 * Модельное и настенное время подписываются раздельно (§4).
 */
export function formatModelTime(seconds: Maybe, options: { withSeconds?: boolean } = {}): string {
  if (!isPresent(seconds)) return NO_DATA
  const s = Math.max(0, Math.floor(seconds))
  const hh = String(Math.floor(s / 3600)).padStart(2, '0')
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return options.withSeconds === false ? `${hh}:${mm}` : `${hh}:${mm}:${ss}`
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (value == null) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Настенное время: «02:41» или «12:41:07». Часовой пояс — браузера. */
export function formatClock(value: string | Date | null | undefined, options: { withSeconds?: boolean } = {}): string {
  const d = toDate(value)
  if (!d) return NO_DATA
  const base = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return options.withSeconds ? `${base}:${pad2(d.getSeconds())}` : base
}

/** Дата: «05.12.2026». */
export function formatDate(value: string | Date | null | undefined): string {
  const d = toDate(value)
  if (!d) return NO_DATA
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`
}

/** Календарная дата из строки «2026-11-05» — без перевода в часовой пояс браузера: «05.11.2026». */
export function formatIsoDate(value: string | null | undefined): string {
  const m = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return m ? `${m[3]}.${m[2]}.${m[1]}` : NO_DATA
}

/** Дата и время: «05.12.2026, 02:41». */
export function formatDateTime(value: string | Date | null | undefined): string {
  const d = toDate(value)
  if (!d) return NO_DATA
  return `${formatDate(d)}, ${formatClock(d)}`
}

// ── Время сценария (моменты заявок и планов, ARCHITECTURE §4, §15.2) ─────
// Моменты `*_at` приходят как ISO 8601 со смещением сценария (+09:00). Показываем время
// по смещению из строки, а не по часовому поясу браузера: разбираем строку, а не new Date().

const ISO_AT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

interface WallTime {
  year: number
  month: number
  day: number
  hours: number
  minutes: number
  seconds: number
}

function parseAt(value: string | null | undefined): WallTime | null {
  if (typeof value !== 'string') return null
  const m = ISO_AT.exec(value.trim())
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const wall = { year: +y!, month: +mo!, day: +d!, hours: +h!, minutes: +mi!, seconds: s ? +s : 0 }
  if (wall.month < 1 || wall.month > 12 || wall.day < 1 || wall.day > 31 || wall.hours > 23 || wall.minutes > 59) return null
  return wall
}

/** Момент сценария «2026-12-05T09:45:00+09:00» → «09:45» (по смещению из строки). */
export function formatAt(value: string | null | undefined, options: { withSeconds?: boolean } = {}): string {
  const w = parseAt(value)
  if (!w) return NO_DATA
  const base = `${pad2(w.hours)}:${pad2(w.minutes)}`
  return options.withSeconds ? `${base}:${pad2(w.seconds)}` : base
}

/** Момент сценария с датой: «05.12.2026, 09:45». */
export function formatAtDate(value: string | null | undefined): string {
  const w = parseAt(value)
  if (!w) return NO_DATA
  return `${pad2(w.day)}.${pad2(w.month)}.${w.year}, ${pad2(w.hours)}:${pad2(w.minutes)}`
}

/** Момент сценария коротко, для таблиц: «05.12, 09:45». */
export function formatAtDay(value: string | null | undefined): string {
  const w = parseAt(value)
  if (!w) return NO_DATA
  return `${pad2(w.day)}.${pad2(w.month)}, ${pad2(w.hours)}:${pad2(w.minutes)}`
}

/** Длительность со знаком (выигрыш или проигрыш): «+16 мин», «−9 мин». Ноль — «0 мин». */
export function formatDurationDelta(seconds: Maybe): string {
  if (!isPresent(seconds)) return NO_DATA
  const text = formatDuration(Math.abs(seconds))
  if (Math.round(Math.abs(seconds) / 60) === 0) return text
  return `${seconds < 0 ? MINUS : '+'}${text}`
}

/**
 * Лента расписания: «старт плана + секунды расчёта» → «09:17» (ARCHITECTURE §4 — единственная
 * допустимая арифметика со временем во frontend). Сложение идёт в настенном времени строки.
 */
export function formatClockAt(startAt: string | null | undefined, offsetSeconds: Maybe): string {
  const w = parseAt(startAt)
  if (!w || !isPresent(offsetSeconds)) return NO_DATA
  const t = new Date(Date.UTC(w.year, w.month - 1, w.day, w.hours, w.minutes, w.seconds) + Math.round(offsetSeconds) * 1000)
  return `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`
}

/**
 * Остаток до срока заявки (`deadline_delta_s` от backend): «осталось 45 мин»;
 * отрицательный — «Просрочена на 12 мин».
 */
export function formatDeadlineDelta(deltaSeconds: Maybe): string {
  if (!isPresent(deltaSeconds)) return NO_DATA
  if (deltaSeconds < 0) return `Просрочена на ${formatDuration(-deltaSeconds)}`
  return `осталось ${formatDuration(deltaSeconds)}`
}

// ── Расстояние, масса, скорость ──────────────────────────────────────────

/** Расстояние из метров в км, 1 знак: «11,2 км», «14,1 км», «0,5 км». */
export function formatDistance(meters: Maybe): string {
  if (!isPresent(meters)) return NO_DATA
  return withUnit(meters / 1000, 'км', { maxFraction: 1, minFraction: 1 })
}

/** Значение справочника, заданное в километрах (дальность транспорта): «40 км», «7,5 км». Без пересчёта единиц. */
export function formatKm(km: Maybe): string {
  return withUnit(km, 'км', { maxFraction: 1 })
}

/** Короткие расстояния в метрах: «420 м» (привязка к дороге и т. п.). */
export function formatMeters(meters: Maybe): string {
  return withUnit(meters, 'м')
}

/** Масса: «6 кг», «2,5 кг», «0,25 кг». */
export function formatMass(kg: Maybe): string {
  return withUnit(kg, 'кг', { maxFraction: 2 })
}

/** Количество: «2 шт». */
export function formatUnits(units: Maybe): string {
  return withUnit(units, 'шт')
}

/** Скорость: «60 км/ч». */
export function formatSpeed(kmh: Maybe): string {
  return withUnit(kmh, 'км/ч', { maxFraction: 1 })
}

/** Доля 0…1 в проценты: «47 %». */
export function formatPercent(fraction: Maybe): string {
  if (!isPresent(fraction)) return NO_DATA
  return withUnit(fraction * 100, '%')
}

// ── Погода ───────────────────────────────────────────────────────────────

/** «−12 °C». */
export function formatTemperature(celsius: Maybe): string {
  return withUnit(celsius, '°C', { maxFraction: 1 })
}

/** «4 м/с». */
export function formatWind(ms: Maybe): string {
  return withUnit(ms, 'м/с', { maxFraction: 1 })
}

/** Видимость из метров: «10 км», «800 м». */
export function formatVisibility(meters: Maybe): string {
  if (!isPresent(meters)) return NO_DATA
  return meters >= 1000 ? withUnit(meters / 1000, 'км', { maxFraction: 1 }) : formatMeters(meters)
}

// ── Координаты ───────────────────────────────────────────────────────────

/**
 * Координаты WGS-84, 5 знаков: «60.40571, 111.76428».
 * Здесь десятичная точка, как в макете: запятая разделяет широту и долготу,
 * и десятичная запятая сделала бы запись неоднозначной.
 */
export function formatCoords(lat: Maybe, lon: Maybe): string {
  if (!isPresent(lat) || !isPresent(lon)) return NO_DATA
  const f = (v: number) => {
    const s = roundTo(v, 5).toFixed(5)
    return s.startsWith('-') ? MINUS + s.slice(1) : s
  }
  return `${f(lat)}, ${f(lon)}`
}

// ── Прочее ───────────────────────────────────────────────────────────────

/** Подставляет «Нет данных» для отсутствующей строки. */
export function formatText(value: string | null | undefined): string {
  return value == null || value.trim() === '' ? NO_DATA : value
}

/** Склонение: plural(3, ['рейс', 'рейса', 'рейсов']) → «рейса». */
export function plural(n: number, forms: readonly [one: string, few: string, many: string]): string {
  const abs = Math.abs(Math.trunc(n))
  const mod10 = abs % 10
  const mod100 = abs % 100
  if (mod10 === 1 && mod100 !== 11) return forms[0]
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1]
  return forms[2]
}
