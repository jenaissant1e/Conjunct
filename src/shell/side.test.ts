import { beforeEach, expect, test } from 'bun:test'
import type { SessionMeta } from '../lib/types'
const kept = new Map<string, string>()
Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } })
const S = await import('./side')
beforeEach(() => kept.clear())
const now = new Date(2026, 2, 30, 0, 30), at = (d: number, h: number) => new Date(2026, 2, d, h).getTime()
const s = (id: string, updatedAt: number, pinned = false) => ({ id, updatedAt, pinned }) as SessionMeta

test('groups go by calendar day, also half an hour after midnight', () => {
  const g = S.group([s('a', at(30, 0)), s('b', at(29, 23)), s('c', at(24, 1)), s('d', at(23, 23)), s('p', at(1, 1), true)], now)
  expect(g.map(([n, l]) => `${n}:${l.map(x => x.id)}`)).toEqual(['Pinned:p', 'Today:a', 'Yesterday:b', 'This week:c', 'Earlier:d'])
  expect(S.group([], now)).toEqual([])
})
test('a click opens the row that was pressed, even if another one slid under the pointer', () => {
  const up = { detail: 1, clientX: 12, clientY: 40 }
  expect(S.clicked({ id: 'a', x: 10, y: 40 }, 'b', up)).toBe('a')
  expect(S.clicked({ id: 'a', x: 10, y: 90 }, 'b', up)).toBe(null)
  expect(S.clicked(null, 'b', up)).toBe(null)
  expect(S.clicked({ id: 'a', x: 10, y: 40 }, 'b', { ...up, detail: 0 })).toBe('b')
})
test('the width stays within 220 and 480', () => expect([100, 300.4, 900, NaN].map(S.clampSide)).toEqual([220, 300, 480, 264]))
test('folded sections are kept', () => {
  expect(S.useSections.getState().closed['Prompt library']).toBe(true)
  S.toggleSection('Today'); expect(JSON.parse(kept.get('vc.sections')!).Today).toBe(true)
  S.toggleSection('Today'); expect(JSON.parse(kept.get('vc.sections')!).Today).toBe(false)
})
test('the last conversation is read back, and nonsense is ignored', () => {
  S.writeLast({ id: 'x', space: 'code' }); expect(S.readLast()).toEqual({ id: 'x', space: 'code' })
  for (const bad of ['{', '4', '{"id":3,"space":"chat"}', '{"id":"a","space":"moon"}']) { kept.set('vc.last', bad); expect(S.readLast()).toBe(null) }
})
