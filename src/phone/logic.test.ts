import { expect, test } from 'bun:test'
import type { Message, Model, SessionMeta } from '../lib/types'
import { askIn, choicesOf, mayWrite, pageOf } from './logic'

const s = (o: Partial<SessionMeta>) => ({ id: 'a', title: 'T', space: 'code', access: 'ask', ...o } as SessionMeta)
test('only the few known questions get through', () => {
  expect(askIn({ op: 'list', extra: 1 })).toEqual({ op: 'list' }); expect(askIn({ op: 'send', id: 'a', text: 'hi' })).toEqual({ op: 'send', id: 'a', text: 'hi' })
  for (const bad of [null, 'x', {}, { op: 'eval', id: 'a' }, { op: 'send', id: 'a', text: '  ' }, { op: 'send', id: 'a', text: 'x'.repeat(20_001) }, { op: 'chat' }, { op: 'allow', id: 'a' }, { op: 'chat', id: { $: 1 } }]) expect(askIn(bad)).toBeNull()
})
test('the AI can be changed, with a level it has', () => {
  expect(askIn({ op: 'models', id: 'a' })).toEqual({ op: 'models', id: 'a' }); expect(askIn({ op: 'model', id: 'a', key: 'x:1', effort: 'high', more: 1 })).toEqual({ op: 'model', id: 'a', key: 'x:1', effort: 'high' }); expect(askIn({ op: 'model', id: 'a', key: 'x:1' })).toEqual({ op: 'model', id: 'a', key: 'x:1' })
  for (const bad of [{ op: 'model', id: 'a' }, { op: 'model', id: 'a', key: 5 }, { op: 'model', id: 'a', key: 'x', effort: '' }, { op: 'model', key: 'x' }]) expect(askIn(bad)).toBeNull()
  const m = (o: Partial<Model>): Model => ({ key: 'claude:o', provider: 'claude', id: 'o', name: 'Opus', brand: 'claude', company: 'Anthropic', efforts: ['low', 'high'], defaultEffort: 'low', free: false, vision: true, ...o }), all = [m({}), m({ key: 'opencode:k', provider: 'opencode', name: 'Kimi', brand: 'kimi', company: 'Moonshot', efforts: [], defaultEffort: undefined, free: true })]
  const c = choicesOf(all, ['opencode:k'], 'claude:o', 'high'); expect(c.level).toBe('high'); expect(c.groups.map(g => g.name)).toEqual(['Favourites', 'Anthropic']); expect(c.groups[1].models[0].levels).toEqual([{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }])
  expect(choicesOf(all, [], 'claude:o', 'gone').level).toBe('low'); expect(choicesOf(all, [], 'opencode:k', 'high').level).toBeNull()
  expect(pageOf(s({}), [], false, undefined, false, all[0], 'high').ai).toEqual({ name: 'Opus', brand: 'claude', level: 'High' })
})
test('a phone cannot use chats that act without asking, unless allowed', () => { expect(mayWrite(s({ access: 'full' }), false)).toContain('only read'); expect(mayWrite(s({ access: 'edits' }), false)).not.toBeNull(); expect(mayWrite(s({ access: 'full' }), true)).toBeNull(); expect(mayWrite(s({}), false)).toBeNull(); expect(mayWrite(s({ space: 'chat', access: 'full' }), false)).toBeNull() })
test('the page has words and steps, not what is inside files', () => {
  const m: Message = { id: 'm', role: 'assistant', createdAt: 1, status: 'done', parts: [{ type: 'text', text: 'Hi' }, { type: 'tool', tool: { id: 't', kind: 'read', title: '', status: 'done', paths: ['C:/secret.txt'], output: 'TOP SECRET' } as never }] }
  const p = pageOf(s({}), [m], false, undefined, false); expect(p.lines[0].parts).toEqual([{ t: 'text', v: 'Hi' }, { t: 'step', v: 'Read a file' }]); expect(JSON.stringify(p)).not.toContain('SECRET')
})
