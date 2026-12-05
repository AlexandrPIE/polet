/**
 * Слово сравнения итогов двух сценариев (DESIGN §3.3, столбец «Разница»).
 *
 * Разность `delta = B − A` (осторожный минус базовый) отдаёт backend в `GET /scenarios/diff`
 * (`results.<метрика>.delta_s | delta_rub`). Здесь нет арифметики: слово выбирается по знаку разности,
 * модуль берётся только для показа.
 */

/** Что сравниваем: длительность (меньше — лучше), момент (раньше/позже), деньги (дешевле/дороже). */
export type CompareKind = 'duration' | 'moment' | 'money'

const WORDS: Record<CompareKind, { more: string; less: string }> = {
  duration: { more: 'дольше', less: 'быстрее' },
  moment: { more: 'позже', less: 'раньше' },
  money: { more: 'дороже', less: 'дешевле' },
}

export interface Comparison {
  /** «дороже», «быстрее», «без изменений»; `null` — разности нет («Нет данных»). */
  word: string | null
  /** Модуль разности для показа рядом со словом; `null` — без числа. */
  amount: number | null
}

/**
 * Сравнение по разности из API.
 * `sameOnScreen` — оба значения столбцов после форматирования выглядят одинаково: тогда «без изменений»
 * без числа, чтобы не показывать «дороже на 0 ₽» из-за долей рубля.
 */
export function compare(kind: CompareKind, delta: number | null | undefined, sameOnScreen = false): Comparison {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return { word: null, amount: null }
  if (delta === 0 || sameOnScreen) return { word: 'без изменений', amount: null }
  const w = WORDS[kind]
  return { word: delta > 0 ? w.more : w.less, amount: Math.abs(delta) }
}
