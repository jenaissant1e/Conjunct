import { expect, test } from 'bun:test'
import { lean, nearest, sortEfforts } from './effort'
import { tierOf } from '../effortFx'

test('efforts run from least to most', () => {
  expect(sortEfforts(['max', 'high', 'low', 'xhigh', 'medium', 'none'])).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
  expect(sortEfforts(['turbo', 'low'])).toEqual(['low', 'turbo'])
})
test('the thumb lands on stops and never leaves the track', () => {
  expect([nearest(-1, 4), nearest(.34, 4), nearest(9, 4), nearest(.5, 1)]).toEqual([0, 1, 3, 0])
  for (let n = 2; n < 7; n++) {
    let last = -1
    for (let p = 0; p <= 1.0001; p += .005) { const v = lean(p, n); expect(v).toBeGreaterThanOrEqual(last - 1e-9); expect(v).toBeLessThanOrEqual(1 + 1e-9); last = v }
    expect(lean(1, n)).toBeCloseTo(1)
  }
})
test('only the high levels power up, each its own way', () => {
  expect(['off', 'low', 'medium', 'high', 'xhigh', 'max'].map(tierOf)).toEqual([0, 0, 0, 1, 2, 3])
})
