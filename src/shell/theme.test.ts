import { beforeAll, expect, test } from 'bun:test'
let t: typeof import('./theme')
beforeAll(async () => {
  const mq = { matches: false, addEventListener() {} }
  Object.assign(globalThis, { matchMedia: () => mq, document: { documentElement: { dataset: {}, style: {} } } })
  t = await import('./theme')
})
const BG = { midnight: '#1b1b1d', graphite: '#2d2f32', daylight: '#ffffff' } as const
test('every accent reads at 4.5:1 with readable ink', () => {
  for (const th of ['midnight', 'graphite', 'daylight'] as const) for (const c of ['#000000', '#ffffff', '#ffff00', '#0000ff', '#777777', '#d9dcdc', '#5b8dff', '#8fce3a', '#f0567a']) {
    const a = t.accentFor(c, th)
    expect(t.contrast(a.accent, BG[th])).toBeGreaterThanOrEqual(4.5); expect(t.contrast(a.accent, a.ink)).toBeGreaterThanOrEqual(4.5)
  }
})
test('a white picture is dimmed far more than a dark one', () => {
  const white = t.neededDim('midnight', { light: [255, 255, 255], dark: [255, 255, 255] }), dark = t.neededDim('midnight', { light: [20, 20, 24], dark: [0, 0, 0] })
  expect(white).toBeGreaterThan(80); expect(white).toBeLessThan(100); expect(dark).toBe(0)
})
test('missing appearance falls back to defaults', () => expect(t.appearanceOf({} as never).chatWidth).toBe('normal'))
