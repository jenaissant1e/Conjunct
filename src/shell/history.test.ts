import { expect, test } from 'bun:test'
import { step, visit, type Place, type Trail } from './history'
const p = (session: string | null, view: Place['view'] = session ? 'session' : 'home'): Place => ({ space: 'chat', view, session })
const all = () => true, start: Trail = { past: [], now: null, next: [] }
const walk = (...l: Place[]) => l.reduce(visit, start)
test('back then forward returns to the same place', () => {
  const t = walk(p(null), p('a'), p('b')), b = step(t, 'back', all)!
  expect(b.now).toEqual(p('a')); expect(step(b, 'forward', all)).toEqual(t)
})
test('a repeated place is recorded once, and a new visit clears forward', () => {
  expect(walk(p('a'), p('a')).past).toHaveLength(0)
  const b = step(walk(p('a'), p('b')), 'back', all)!
  expect(visit(b, p('c'))).toEqual({ past: [p('a')], now: p('c'), next: [] })
})
test('deleted sessions are skipped, and the ends stop', () => {
  const t = walk(p('a'), p('gone'), p('c'))
  expect(step(t, 'back', x => x.session !== 'gone')!.now).toEqual(p('a'))
  expect(step(t, 'forward', all)).toBeNull(); expect(step(walk(p('a')), 'back', all)).toBeNull()
})
