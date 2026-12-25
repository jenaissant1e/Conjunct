import { expect, test } from 'bun:test'
import type { Checkpoint, Message } from '../../lib/types'
import { pointAt } from './revert'
const m = (id: string, role: 'user' | 'assistant') => ({ id, role, createdAt: 0, parts: [] }) as Message
const c = (id: string, messageId: string, createdAt: number) => ({ id, sessionId: 's', messageId, createdAt, label: '', filesChanged: 1 }) as Checkpoint
const l = [m('u1', 'user'), m('a1', 'assistant'), m('u2', 'user'), m('a2', 'assistant'), m('u3', 'user'), m('a3', 'assistant')]
test('files go back to before the first change from that message on', () => {
  const cps = [c('undo of 2', 'a2', 9), c('3', 'a3', 5), c('2', 'a2', 3), c('1', 'a1', 1)]
  expect(pointAt(l, cps, 'u1')?.id).toBe('1'); expect(pointAt(l, cps, 'u2')?.id).toBe('2'); expect(pointAt(l, cps, 'u3')?.id).toBe('3')
})
test('a message that only talked still finds later changes, and never earlier ones', () => {
  expect(pointAt(l, [c('3', 'a3', 5)], 'u1')?.id).toBe('3'); expect(pointAt(l, [c('1', 'a1', 1)], 'u2')).toBeUndefined(); expect(pointAt(l, [], 'gone')).toBeUndefined()
})
