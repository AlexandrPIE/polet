import { describe, expect, it } from 'vitest'
import { chooseLabelSide, type LabelSideInput } from './labels'

const area = { left: 368, top: 64, right: 958, bottom: 756 }
const at = (x: number, y: number) => ({ left: x - 18, right: x + 18, top: y - 18, bottom: y + 18 })
const base: Omit<LabelSideInput, 'marker'> = { labelWidth: 110, labelHeight: 20, preferred: 'left', area, obstacles: [] }

describe('сторона подписи маркера', () => {
  it('посреди карты — предпочтительная сторона', () => {
    expect(chooseLabelSide({ ...base, marker: at(660, 400) })).toBe('left')
    expect(chooseLabelSide({ ...base, preferred: 'right', marker: at(660, 400) })).toBe('right')
  })

  it('у левого края свободной области «устарело» переносится направо', () => {
    expect(chooseLabelSide({ ...base, marker: at(420, 400) })).toBe('right')
  })

  it('у правого края подпись расчётного положения переносится налево', () => {
    expect(chooseLabelSide({ ...base, preferred: 'right', labelWidth: 210, marker: at(900, 300) })).toBe('left')
  })

  it('подпись не прячется под легенду', () => {
    const legend = { left: 360, top: 520, right: 560, bottom: 690 }
    expect(chooseLabelSide({ ...base, marker: at(620, 600), obstacles: [legend] })).toBe('right')
    // Выше легенды — остаётся слева
    expect(chooseLabelSide({ ...base, marker: at(620, 480), obstacles: [legend] })).toBe('left')
  })

  it('слева легенда, справа край области — подпись над маркером', () => {
    // Расчётное положение у базы: обе панели закреплены, маршрут вписан сбоку от легенды.
    const legend = { left: 444, top: 551, right: 686, bottom: 738 }
    const hud = { left: 730, top: 636, right: 954, bottom: 738 }
    const narrowRight = { ...area, left: 452, right: 946 }
    expect(
      chooseLabelSide({ ...base, preferred: 'right', labelWidth: 200, area: narrowRight, marker: at(817, 612), obstacles: [legend, hud] }),
    ).toBe('top')
  })

  it('у плашки сверху подпись уходит вниз', () => {
    const banner = { left: 450, top: 150, right: 950, bottom: 200 }
    const tight = { ...area, left: 700, right: 840 }
    expect(chooseLabelSide({ ...base, area: tight, marker: at(770, 215), obstacles: [banner] })).toBe('bottom')
  })

  it('не помещается нигде — та сторона, где видно больше; ничья — раньше по порядку', () => {
    const narrow = { ...area, left: 500, right: 640 }
    expect(chooseLabelSide({ ...base, area: narrow, marker: at(520, 400) })).toBe('right')
    // Очень длинная подпись: над маркером она вылезает за оба края меньше, чем сбоку за один
    expect(chooseLabelSide({ ...base, area: narrow, labelWidth: 400, marker: at(570, 400) })).toBe('top')
  })
})
