import { expect, test } from 'bun:test'
import { added, CATALOG, matches, serverOf } from './catalog'

test('every offer can be added and is then found again', () => { for (const o of CATALOG) { const s = serverOf(o, '', []); expect(added(o, [s])).toBe(s); expect(o.url ? o.url.startsWith('https://') : !!o.run?.length).toBe(true); expect(CATALOG.filter(x => added(x, [s])).length).toBe(1) } })
test('a key goes into the header once, names never clash', () => { const g = CATALOG.find(o => o.id === 'github')!; expect(serverOf(g, ' Bearer abc ', []).headers).toEqual({ Authorization: 'Bearer abc' }); expect(serverOf(g, '', ['GitHub']).name).toBe('github-2'); expect(serverOf(g, '', []).headers).toEqual({}) })
test('search needs every word', () => { expect(matches('git issue', 'GitHub', 'Read issues')).toBe(true); expect(matches('git foo', 'GitHub')).toBe(false); expect(matches('', 'x')).toBe(true) })
