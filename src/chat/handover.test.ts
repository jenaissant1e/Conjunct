import { expect, test } from 'bun:test'
import type { Message } from '../lib/types'
import { transcript } from './handover'

const m = (role: 'user' | 'assistant', text: string): Message => ({ id: text, role, createdAt: 1, modelName: role === 'user' ? undefined : 'Claude', parts: [{ type: 'thinking', text: 'secret' }, { type: 'text', text }] })
test('keeps the order and names who spoke, without thoughts', () => expect(transcript([m('user', 'Hi'), m('assistant', 'Hello')])).toBe('Me:\nHi\n\nClaude:\nHello'))
test('drops the oldest first and says so', () => { const t = transcript([m('user', 'a'.repeat(50)), m('assistant', 'new')], 30); expect(t).toStartWith('[Earlier messages'); expect(t).toContain('new'); expect(t).not.toContain('aaa') })
test('one huge message is shortened, nothing is an empty text', () => { expect(transcript([m('user', 'b'.repeat(99))], 20)).toContain('[shortened]'); expect(transcript([])).toBe('') })
