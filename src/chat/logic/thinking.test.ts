import { expect, test } from 'bun:test'
import { BRAND } from '../../lib/brand'
import type { Brand } from '../../lib/types'
import { WORDS, WORD_MS, wordAt } from './thinking'

test('every AI has its own words', () => {
  const all = (Object.keys(BRAND) as Brand[]).flatMap(b => { expect(WORDS[b].length).toBeGreaterThan(3); return [...WORDS[b]] })
  expect(new Set(all).size).toBe(all.length)
  for (const w of all) expect(w.length).toBeLessThan(30)
})
test('the word changes with time, stays put in between, and never runs out', () => {
  const at = (ms: number) => wordAt('gemini', 'm1', ms)
  expect(at(0)).toBe(at(WORD_MS - 1)); expect(at(0)).not.toBe(at(WORD_MS)); expect(at(-50)).toBe(at(0))
  expect(new Set(WORDS.gemini.map((_, i) => at(i * WORD_MS))).size).toBe(WORDS.gemini.length)
  expect(WORDS.gemini).toContain(at(1e9))
})
test('an unknown AI just thinks', () => { expect(wordAt(undefined, 'x', 0)).toBe('Thinking'); expect(wordAt('new-one' as Brand, 'x', 0)).toBe('Thinking') })
