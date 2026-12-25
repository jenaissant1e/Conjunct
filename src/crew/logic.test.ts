import { expect, test } from 'bun:test'
import type { SessionMeta, TurnEvent } from '../lib/types'
import { board, follow } from './logic'

const s = (id: string, o: Partial<SessionMeta> = {}) => ({ id, title: id, space: 'code', updatedAt: 1000, messageCount: 2, archived: false, ...o } as SessionMeta), e = (x: object) => ({ sessionId: 'a', messageId: 'm', ...x } as TurnEvent)
test('follows a reply without changing for every letter', () => {
  const a = follow(undefined, e({ type: 'thinking', delta: 'x' }), 5)!; expect(a).toMatchObject({ since: 5, step: 'Thinking' }); expect(follow(a, e({ type: 'thinking', delta: 'y' }), 9)).toBe(a)
  expect(follow(a, e({ type: 'tool', tool: { id: '1', kind: 'edit', title: '', paths: ['x/a.ts'], status: 'running' } }), 9)).toMatchObject({ since: 5, step: 'Edits a.ts' }); expect(follow(a, e({ type: 'end' }), 9)).toBeUndefined()
})
test('sorts every chat into one place', () => {
  const b = board([s('ask'), s('run'), s('new'), s('old', { updatedAt: -1e9 }), s('gone', { archived: true }), s('swarm')], { ask: true, run: true }, new Set(['ask']), {}, { swarm: [{ id: 'h', name: '', task: '', model: '', state: 'working', step: '', updatedAt: 0 }] }, 2000)
  expect([b.needs, b.works, b.done].map(l => l.map(c => c.s.id))).toEqual([['ask'], ['run', 'swarm'], ['new']])
})
