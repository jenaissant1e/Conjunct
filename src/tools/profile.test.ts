import { expect, test } from 'bun:test'
import { cleanHandle, cumulative, duration, peakDay, weekly } from './profile'
import { isoDay, type Day } from './usage'
const day = (back: number, total: number): Day => ({ date: isoDay(new Date(2026, 5, 30 - back)), input: total, output: 0, thinking: 0, cached: 0, total, turns: total ? 1 : 0, avgMs: 0 })
const days = Array.from({ length: 400 }, (_, i) => day(399 - i, i % 2 ? 10 : 0))

test('peak day', () => {
  expect(peakDay([day(2, 5), day(1, 9), day(0, 1)])?.total).toBe(9)
  expect(peakDay([day(0, 0)])).toBeNull()
  expect(peakDay([])).toBeNull()
})
test('cumulative ends at the lifetime total and never drops', () => {
  const c = cumulative(days)
  expect(c.at(-1)!.total).toBe(2000)
  expect(c.every((b, i) => !i || b.total >= c[i - 1].total)).toBe(true)
  expect(c.length).toBe(weekly(days).length)
})
test('usernames follow the rule of the core', () => {
  expect(cleanHandle('@Ada Love_1!')).toBe('adalove_1')
  expect(cleanHandle('x'.repeat(50)).length).toBe(30)
})
test('durations', () => { expect([0, 9000, 125_000, 7_500_000].map(duration)).toEqual(['–', '9s', '2m 5s', '2h 5m']) })
