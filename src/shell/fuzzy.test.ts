import { expect, test } from 'bun:test'
import { marks, score, top } from './fuzzy'
const best = (q: string, l: string[]) => top(l, p => score(q, p.toLowerCase(), p.lastIndexOf('/') + 1), 5).map(r => r.x)
test('file name beats folder', () => expect(best('store', ['src/store/index.ts', 'src/lib/store.ts', 'docs/restore.md'])[0]).toBe('src/lib/store.ts'))
test('initials find camel and dashed names', () => expect(best('cvts', ['src/code/CodeView.tsx', 'src/x.ts'])).toContain('src/code/CodeView.tsx'))
test('no match is dropped', () => expect(best('zzz', ['a.ts'])).toEqual([]))
test('marks point at the letters', () => expect(marks('app', 'src/app.tsx', 4)).toEqual([4, 5, 6]))
test('20,000 paths score quickly', () => {
  const l = Array.from({ length: 20_000 }, (_, i) => `packages/core/src/view/calendar-${i}.ts`)
  const t = performance.now(); best('cal19', l); expect(performance.now() - t).toBeLessThan(150)
})
