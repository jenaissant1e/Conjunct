import { expect, test } from 'bun:test'
import type { Message } from '../../lib/types'
import { compactText, contextUse, sinceCompact } from './compaction'
const m = (id: string, text: string, x: Partial<Message> = {}) => ({ id, role: 'user', createdAt: 0, parts: [{ type: 'text', text }], ...x }) as Message
const l = [m('1', 'old words', { usage: { used: 90, size: 100 } }), m('2', 'the summary', { role: 'assistant', compacted: { before: 90 } }), m('3', 'newer words')]
test('only the last summary and what follows count', () => {
  expect(sinceCompact(l).map(x => x.id)).toEqual(['2', '3']); expect(contextUse(l)).toBeUndefined(); expect(contextUse(l.slice(0, 1))?.used).toBe(90)
  const t = compactText(l, 'the colours'); expect(t).toContain('EARLIER SUMMARY: the summary'); expect(t).toContain('newer words'); expect(t).toContain('the colours'); expect(t).not.toContain('old words')
})
test('a long chat keeps its newest messages and the earlier summary', () => {
  const t = compactText([l[1], ...Array.from({ length: 50 }, (_, i) => m(`n${i}`, `word${i}. ` + 'x'.repeat(400)))], '', 5000)
  expect(t).toContain('the summary'); expect(t).toContain('word49.'); expect(t).not.toContain('word3.'); expect(t.length).toBeLessThan(6500)
})
