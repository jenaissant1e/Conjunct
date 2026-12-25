import { expect, test } from 'bun:test'
import type { Message } from '../lib/types'
import { chosen, risks } from './logic'

const m = (role: 'user' | 'assistant', text: string, status?: Message['status']): Message => ({ id: text, role, createdAt: 1, status, parts: [{ type: 'text', text }] })
test('the last answer comes with its question, and nothing unfinished', () => {
  const l = [m('user', 'a'), m('assistant', 'b'), m('user', 'c'), m('assistant', 'd'), m('assistant', 'e', 'streaming')]
  expect(chosen(l, 'last').map(x => x.id)).toEqual(['c', 'd']); expect(chosen(l, 'all').length).toBe(4); expect(chosen([m('user', 'x')], 'last').length).toBe(1); expect(chosen([], 'last')).toEqual([])
})
test('warns about what should not be shared', () => {
  expect(risks([m('user', 'use sk-abcdefghijklmnop1234')])).toEqual(['something that looks like a key']); expect(risks([m('user', 'mail bo@example.com')])).toEqual(['an email address'])
  expect(risks([m('user', 'C:\\Users\\Bo\\x')])).toEqual(['your Windows user name']); expect(risks([m('user', 'password: hunter22')])).toHaveLength(1); expect(risks([m('user', 'What is a token? Use a secret garden.')])).toEqual([])
})
