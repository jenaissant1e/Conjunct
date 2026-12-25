import { expect, test } from 'bun:test'
import type { Friend } from '../lib/types'
import { howLong, line, NOTHING, order, statusOf } from './logic'

const doing = { kind: 'code' as const, ai: 'Claude', project: 'secret' }
const f = (o: Partial<Friend>): Friend => ({ id: '1', handle: 'bo', name: 'Bo', avatar: null, state: 'friend', online: true, mood: 'online', note: '', kind: null, ai: null, project: null, since: null, ...o })
test('work is only shared when switched on, and the project needs its own switch', () => {
  expect(statusOf(NOTHING, doing, 'x')).toEqual({ mood: 'online', note: '', kind: null, ai: null, project: null, since: 'x' })
  expect(statusOf({ ...NOTHING, project: true }, doing, 'x')).toMatchObject({ kind: null, project: null })
  expect(statusOf({ ...NOTHING, activity: true }, doing, 'x')).toMatchObject({ kind: 'code', ai: 'Claude', project: null })
  expect(statusOf({ ...NOTHING, activity: true, project: true }, doing, 'x')).toMatchObject({ project: 'secret' })
  expect(statusOf({ ...NOTHING, mood: 'hidden', activity: true }, doing, 'x')).toBeNull()
})
test('one line per friend', () => { expect(line(f({ online: false, note: 'old' }))).toBe('Offline'); expect(line(f({ kind: 'code', ai: 'Claude', project: 'x' }))).toBe('Building x with Claude'); expect(line(f({ mood: 'busy' }))).toBe('Busy'); expect(line(f({ state: 'asks' }))).toBe('Wants to be friends') })
test('order and time', () => { expect(order([f({ id: 'a', online: false }), f({ id: 'b' }), f({ id: 'c', state: 'asks' })]).map(x => x.id)).toEqual(['c', 'b', 'a']); expect(howLong(new Date(1000).toISOString(), 1000 + 65 * 60_000)).toBe('1 h 5 min'); expect(howLong(null)).toBe('') })
