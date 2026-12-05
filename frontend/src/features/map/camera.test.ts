import { describe, expect, it } from 'vitest'
import type { CameraPadding } from '@/features/workspace/panels'
import { cameraPaddingFor, OVERLAY_GAP, OVERLAY_ROOM, paddingCandidates, paddingClearsOverlays } from './camera'

// 1366×768, обе панели закреплены: свободная область между ними.
const p: CameraPadding = { mode: 'wide', top: 64, bottom: 12, left: 360, right: 400 }
// Легенда расчёта (6 строк) над полосой нижнего листа: низ в 76 px от края карты.
const legend = { width: 196, height: 143, bottom: 76 }
const hud = { width: 224, height: 96, bottom: 76 }

describe('отступы камеры с учётом легенды и HUD', () => {
  it('без измерений — прежний постоянный запас снизу', () => {
    expect(paddingCandidates(p, { legend: null, hud: null })).toEqual([cameraPaddingFor(p)])
    expect(cameraPaddingFor(p).bottom).toBe(p.bottom + OVERLAY_ROOM.bottom)
  })

  it('легенда выше постоянного запаса — маршрут над её верхним краем, а не под ней', () => {
    const [above] = paddingCandidates(p, { legend, hud })
    expect(above!.bottom).toBe(legend.bottom + legend.height + OVERLAY_GAP)
    expect(above!.bottom).toBeGreaterThan(cameraPaddingFor(p).bottom)
    expect(above!.left).toBe(p.left + OVERLAY_ROOM.left)
  })

  it('второй вариант обходит легенду сбоку: слева её ширина, снизу — только HUD', () => {
    const [, beside] = paddingCandidates(p, { legend, hud })
    expect(beside!.left).toBe(p.left + legend.width + OVERLAY_GAP)
    expect(beside!.bottom).toBe(hud.bottom + hud.height + OVERLAY_GAP)
  })

  it('высокая легенда мониторинга (8 строк) поднимает нижний отступ выше HUD', () => {
    const tall = { width: 236, height: 190, bottom: 18 }
    const [above, beside] = paddingCandidates(p, { legend: tall, hud: { ...hud, bottom: 18 } })
    expect(above!.bottom).toBe(18 + 190 + OVERLAY_GAP)
    expect(beside!.bottom).toBe(18 + 96 + OVERLAY_GAP)
    expect(beside!.left).toBe(p.left + 236 + OVERLAY_GAP)
  })

  it('без HUD обход сбоку всё равно оставляет маршрут над строкой легенды и полосой листа', () => {
    const [, beside] = paddingCandidates(p, { legend, hud: null })
    expect(beside!.bottom).toBe(legend.bottom + OVERLAY_GAP)
  })

  it('долгая плашка сверху («Связь потеряна») опускает верхний отступ, короткая — нет', () => {
    for (const c of paddingCandidates(p, { legend, hud, top: 260 })) expect(c.top).toBe(260 + OVERLAY_GAP)
    for (const c of paddingCandidates(p, { legend, hud, top: 150 })) expect(c.top).toBe(p.top + OVERLAY_ROOM.top)
    const [above] = paddingCandidates(p, { legend, hud })
    expect(paddingClearsOverlays(above!, p, { legend, hud, top: 260 })).toBe(false)
  })

  it('верх и правый край не зависят от легенды', () => {
    for (const c of paddingCandidates(p, { legend, hud })) {
      expect(c.top).toBe(p.top + OVERLAY_ROOM.top)
      expect(c.right).toBe(p.right + OVERLAY_ROOM.right)
    }
  })
})

describe('закрывает ли выросшая легенда вписанный кадр', () => {
  it('кадр, вписанный над легендой, остаётся чистым, пока легенда не выросла', () => {
    const [above] = paddingCandidates(p, { legend, hud })
    expect(paddingClearsOverlays(above!, p, { legend, hud })).toBe(true)
    // Потеря связи: +2 строки легенды
    expect(paddingClearsOverlays(above!, p, { legend: { ...legend, height: legend.height + 42 }, hud })).toBe(false)
    // Легенда стала короче — перевписывать не нужно
    expect(paddingClearsOverlays(above!, p, { legend: { ...legend, height: 100 }, hud })).toBe(true)
  })

  it('кадр, вписанный сбоку от легенды, не боится её роста в высоту, но боится роста в ширину', () => {
    const [, beside] = paddingCandidates(p, { legend, hud })
    expect(paddingClearsOverlays(beside!, p, { legend: { ...legend, height: 300 }, hud })).toBe(true)
    expect(paddingClearsOverlays(beside!, p, { legend: { ...legend, width: legend.width + 40 }, hud })).toBe(false)
  })

  it('HUD вырос выше нижнего отступа — кадр закрыт', () => {
    const [above] = paddingCandidates(p, { legend, hud })
    expect(paddingClearsOverlays(above!, p, { legend, hud: { ...hud, height: 200 } })).toBe(false)
  })

  it('прежний постоянный запас не спасает от легенды над полосой нижнего листа', () => {
    expect(paddingClearsOverlays(cameraPaddingFor(p), p, { legend, hud: null })).toBe(false)
  })
})
