import { expect, test } from 'bun:test'
import type { Message } from '../../lib/types'
import { candidates, GAP, needsMove, offsetsOf, rangeOf, slotsOf } from './window'
const ids = Array.from({ length: 2000 }, (_, i) => `m${i}`), even = new Map(ids.map(id => [id, 86])), o = offsetsOf(ids, even)   // 100 per message with its gap
test('of 2,000 messages only the visible ones and ten on each side are built', () => {
  expect(rangeOf(o, 50_000, 800, 10)).toEqual({ from: 490, to: 519 }); expect(rangeOf(o, 0, 800, 10)).toEqual({ from: 0, to: 19 })
  expect(rangeOf(o, o[2000] - 800, 800, 10)).toEqual({ from: 1982, to: 2000 }); expect(rangeOf(offsetsOf([], even), 0, 800, 10)).toEqual({ from: 0, to: 0 })
})
test('at every scroll position the visible part is really there', () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, h = new Map(ids.filter(() => rnd() > .3).map(id => [id, 20 + rnd() * 900])), x = offsetsOf(ids, h); let now = rangeOf(x, 0, 800, 10)
  for (let y = 0; y < x[2000] - 800; y += 137) {
    const want = rangeOf(x, y, 800, 10); if (needsMove(now, want, 2000, 10)) now = want
    expect(x[now.from]).toBeLessThanOrEqual(y); expect(x[now.to]).toBeGreaterThanOrEqual(y + 800); expect(now.to - now.from).toBeLessThan(80)
  }
})
test('empty space plus messages is as high as the whole chat', () => {
  for (const [from, to, keep] of [[490, 519, []], [0, 2000, []], [10, 20, [3, 700, 1999]], [0, 0, []]] as [number, number, number[]][]) {
    const s = slotsOf(o, { from, to }, keep), high = s.reduce((n, x) => n + ('i' in x ? 86 : x.space), 0) + s.length * GAP
    expect(high).toBeCloseTo(o[2000], 3); expect(new Set(s.map(x => ('i' in x ? x.i : x.key))).size).toBe(s.length)
  }
})
test('unknown heights are guessed from the known ones', () => expect(offsetsOf(['a', 'b', 'c'], new Map([['a', 100], ['b', 200]]))[3]).toBe(450 + 3 * GAP))
test('find looks at the words, not at the marks around them', () => {
  const m = (text: string) => ({ id: text, role: 'assistant', parts: [{ type: 'text', text }], createdAt: 0 }) as Message, l = [m('one **bo**ld move'), m('a\nb c'), m('x => y'), m('bold')]
  expect(candidates(l, 'BOLD', 9)).toEqual([0, 3]); expect(candidates(l, 'a b', 9)).toEqual([1]); expect(candidates(l, '=>', 9)).toEqual([2]); expect(candidates(l, ' ', 9)).toEqual([]); expect(candidates(l, 'bold', 1)).toEqual([3])
})
