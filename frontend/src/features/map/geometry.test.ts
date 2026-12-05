import { describe, expect, it } from 'vitest'
import { bearingOf, boundsOf, cumulativeLengths, headingAt, headingAtFraction, pointAtFraction, sliceLineByFraction, type LngLat } from './geometry'

// На экваторе cos(широты) = 1: длины звеньев равны разнице координат.
const L: LngLat[] = [
  [0, 0],
  [1, 0],
  [1, 3],
]

describe('нарезка геометрии по доле пути (§13.4)', () => {
  it('0 → нечего рисовать, 1 → вся линия', () => {
    expect(sliceLineByFraction(L, 0)).toEqual([])
    expect(sliceLineByFraction(L, 1)).toEqual(L)
    expect(sliceLineByFraction(L, 1.5)).toEqual(L)
    expect(sliceLineByFraction(L, -1)).toEqual([])
    expect(sliceLineByFraction(L, Number.NaN)).toEqual([])
  })

  it('доля считается по длине ломаной, а не по числу вершин', () => {
    // Длина 4: первое звено 1, второе 3. Четверть пути — конец первого звена.
    expect(sliceLineByFraction(L, 0.25)).toEqual([
      [0, 0],
      [1, 0],
    ])
    // Половина пути — 2 единицы: вершина [1,0] и ещё 1 по второму звену.
    const half = sliceLineByFraction(L, 0.5)
    expect(half).toHaveLength(3)
    expect(half[2]![0]).toBeCloseTo(1, 12)
    expect(half[2]![1]).toBeCloseTo(1, 12)
  })

  it('прямая из двух точек (воздушный маршрут) режется внутри звена', () => {
    const line: LngLat[] = [
      [0, 0],
      [0, 10],
    ]
    const s = sliceLineByFraction(line, 0.3)
    expect(s).toHaveLength(2)
    expect(s[1]![1]).toBeCloseTo(3, 12)
  })

  it('исходный массив не меняется', () => {
    const copy = JSON.parse(JSON.stringify(L)) as LngLat[]
    sliceLineByFraction(L, 0.6)
    expect(L).toEqual(copy)
  })

  it('вырожденная линия', () => {
    expect(sliceLineByFraction([[5, 5]], 0.5)).toEqual([])
    expect(
      sliceLineByFraction(
        [
          [5, 5],
          [5, 5],
        ],
        0.5,
      ),
    ).toEqual([])
  })

  it('точка на доле пути совпадает с концом нарезки', () => {
    for (const f of [0, 0.1, 0.25, 0.5, 0.77, 1]) {
      const p = pointAtFraction(L, f)!
      const s = sliceLineByFraction(L, f)
      if (f === 0) expect(p).toEqual([0, 0])
      else {
        expect(p[0]).toBeCloseTo(s[s.length - 1]![0], 12)
        expect(p[1]).toBeCloseTo(s[s.length - 1]![1], 12)
      }
    }
    expect(pointAtFraction([], 0.5)).toBeNull()
  })

  it('на высоких широтах долгота сжата на cos широты', () => {
    const cum = cumulativeLengths([
      [111, 60],
      [112, 60],
    ])
    expect(cum[1]).toBeCloseTo(Math.cos((60 * Math.PI) / 180), 6)
  })
})

describe('камера', () => {
  it('рамка точек', () => {
    expect(boundsOf(L)).toEqual([
      [0, 0],
      [1, 3],
    ])
    expect(boundsOf([])).toBeNull()
  })

  it('азимут: север 0, восток 90', () => {
    expect(
      bearingOf([
        [111.77, 60.36],
        [111.77, 60.46],
      ]),
    ).toBeCloseTo(0, 6)
    expect(
      bearingOf([
        [0, 0],
        [1, 0],
      ]),
    ).toBeCloseTo(90, 6)
    expect(
      bearingOf([
        [0, 1],
        [0, 0],
      ]),
    ).toBeCloseTo(180, 6)
  })
})

describe('курс модели транспорта', () => {
  // Г-образная линия: на север, затем на восток (у экватора, чтобы азимуты были ровными).
  const L: LngLat[] = [
    [0, 0],
    [0, 0.01],
    [0.01, 0.01],
  ]

  it('headingAt — азимут ближайшего звена', () => {
    expect(headingAt(L, [0, 0.004])).toBeCloseTo(0, 3)
    expect(headingAt(L, [0.006, 0.0101])).toBeCloseTo(90, 1)
  })

  it('headingAtFraction — по доле пути, повтор вершины пропускается', () => {
    expect(headingAtFraction(L, 0.25)).toBeCloseTo(0, 3)
    expect(headingAtFraction(L, 0.75)).toBeCloseTo(90, 1)
    expect(headingAtFraction([[0, 0], [0, 0], [0.01, 0]], 0)).toBeCloseTo(90, 1)
  })

  it('вырожденная линия — нет курса', () => {
    expect(headingAt([[1, 1]], [1, 1])).toBeNull()
    expect(headingAtFraction([[1, 1], [1, 1]], 0.5)).toBeNull()
  })
})
