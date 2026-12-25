import { expect, test } from 'bun:test'
import { Lru } from './lru'
test('the entry used longest ago goes first, and is told so', () => {
  const gone: string[] = [], c = new Lru<string, number>('t', 2, { gone: (_, k) => gone.push(k) })
  c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3)
  expect([...c.keys()]).toEqual(['a', 'c']); expect(gone).toEqual(['b']); expect(c.get('b')).toBeUndefined()
})
test('never holds more than its bytes, even for one entry that is too big', () => {
  const c = new Lru<string, string>('t', 100, { bytes: 10, sizeOf: v => v.length })
  for (let i = 0; i < 50; i++) { c.set(`k${i}`, 'x'.repeat(i % 7)); expect(c.bytes).toBeLessThanOrEqual(10) }
  c.set('k', 'abc'); c.set('k', 'a'); c.set('big', 'x'.repeat(11)); expect(c.has('big')).toBe(false); expect(c.bytes).toBeLessThanOrEqual(10)
  c.clear(); expect([c.size, c.bytes]).toEqual([0, 0])
})
