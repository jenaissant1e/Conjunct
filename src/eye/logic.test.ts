import { describe, expect, test } from 'bun:test'
import type { EyeDownload, EyeVisit } from '../lib/types'
import { byDay, connection, dayName, downloadLine, fileName, findTabs, hints, noteTitle, shares, nextAfter, pinsFirst, pretty, readSaved, shortcut, size, target, zoomStep } from './logic'

const v = (url: string, title = '', count = 1, at = 0): EyeVisit => ({ id: 1, url, title, count, at })
const key = (key: string, m = '') => ({ key, code: '', ctrlKey: m.includes('c'), shiftKey: m.includes('s'), altKey: m.includes('a'), metaKey: false })
describe('address', () => {
  test('address or search, with the chosen engine', () => {
    expect(target('example.com', 'bing')).toEqual({ url: 'https://example.com', search: false })
    expect(target(' how to plant basil ', 'duckduckgo')).toEqual({ url: 'https://duckduckgo.com/?q=how%20to%20plant%20basil', search: true })
    expect(target('javascript:alert(1)', 'google').search).toBe(true); expect(target('localhost:3000', 'google').url).toBe('http://localhost:3000')
  })
  test('reads quietly', () => { expect(pretty('https://www.a.b/x%20y?q=1')).toEqual(['a.b', '/x y?q=1']); expect(pretty('http://a.b/')).toEqual(['http://a.b', '']); expect(pretty('eye:history')).toEqual(['Eye', ' / History']) })
  test('typed text stays first, nothing twice', () => {
    const l = hints('git', 'google', [{ key: 4, url: 'https://github.com/', title: 'GitHub' }], [{ id: 1, title: 'GitHub again', url: 'https://www.github.com' }, { id: 2, title: 'Git folder' }], [v('https://x.org/git', 'About git', 9), v('https://gitlab.com/', 'GitLab', 2)])
    expect(l.map(h => [h.kind, h.url])).toEqual([['search', 'https://www.google.com/search?q=git'], ['tab', 'https://github.com/'], ['history', 'https://gitlab.com/'], ['history', 'https://x.org/git']])
    expect(hints('  ', 'google', [], [], [])).toEqual([]); expect(hints('a', 'google', [], [], Array.from({ length: 30 }, (_, i) => v(`https://a${i}.b/`))).length).toBe(8)
  })
})
describe('tabs', () => {
  test('pins first, order kept', () => expect(pinsFirst([{ n: 1, pinned: false }, { n: 2, pinned: true }, { n: 3, pinned: false }, { n: 4, pinned: true }]).map(t => t.n)).toEqual([2, 4, 1, 3]))
  test('neighbour takes over', () => { expect(nextAfter(1, 3)).toBe(1); expect(nextAfter(3, 3)).toBe(2); expect(nextAfter(0, 0)).toBe(0) })
  test('saved tabs survive damage', () => {
    expect(readSaved('{"tabs":[{"url":"https://a.b","title":"A","pinned":true},{"url":"javascript:1"},{"url":"eye:history"},null],"active":9}')).toEqual({ tabs: [{ url: 'https://a.b', title: 'A', pinned: true }, { url: 'eye:history', title: '' }], active: 1 })
    expect(readSaved('nope')).toEqual({ tabs: [], active: 0 }); expect(readSaved(null)).toEqual({ tabs: [], active: 0 })
  })
})
test('shortcuts, and what stays with text fields', () => {
  expect([key('t', 'c'), key('T', 'cs'), key('ArrowLeft', 'a'), key('Tab', 'cs'), key('F5'), key('=', 'c'), key('0', 'c')].map(shortcut)).toEqual(['newTab', 'reopen', 'back', 'prevTab', 'reload', 'zoomIn', 'zoomReset'])
  expect([key('t'), key('c', 'c'), key('ArrowLeft'), key('l', 'ca'), key('Escape')].map(shortcut)).toEqual([null, null, null, null, null])
})
test('zoom steps', () => { expect(zoomStep(1, 1)).toBe(1.1); expect(zoomStep(1, -1)).toBe(.9); expect(zoomStep(5, 1)).toBe(5); expect(zoomStep(.25, -1)).toBe(.25); expect(zoomStep(1.05, -1)).toBe(1) })
test('days', () => {
  const now = new Date(2026, 11, 22, 9), at = (d: number, h = 12) => new Date(2026, 11, d, h).getTime()
  expect([dayName(at(22, 1), now), dayName(at(21, 23), now)]).toEqual(['Today', 'Yesterday']); expect(dayName(at(20), now)).toContain('20')
  expect(byDay([v('a', '', 1, at(22)), v('b', '', 1, at(21)), v('c', '', 1, at(21, 1))], now).map(d => [d.day, d.items.length])).toEqual([['Today', 1], ['Yesterday', 2]])
})
test('downloads in words', () => {
  expect([0, 999, 1500, 25_000_000, 999_900].map(size)).toEqual(['0 B', '999 B', '1.5 KB', '25 MB', '1.0 MB'])
  const d = { received: 1500, total: 3000, state: 'active', missing: false } as EyeDownload
  expect(downloadLine(d)).toBe('1.5 KB of 3.0 KB'); expect(downloadLine({ ...d, held: true })).toBe('Held by the safety check'); expect(downloadLine({ ...d, total: -1 })).toBe('1.5 KB'); expect(downloadLine({ ...d, state: 'done', missing: true })).toBe('Moved or deleted')
})
test('a bad certificate is never called secure', () => { expect(connection('broken', 'https://a.b').tone).toBe('bad'); expect(connection('insecure', 'https://a.b').label).toBe('Not secure') })
test('file names', () => { expect(fileName('a/b: "c"?', '', 'png')).toBe('a b c.png'); expect(fileName('', 'https://www.a.b/x', 'pdf')).toBe('a.b.pdf'); expect(fileName('...', '', 'png')).toBe('page.png') })
test('several pages share the room', () => {
  expect(shares([100, 50_000, 50_000], 40_100)).toEqual([100, 20_000, 20_000]); expect(shares([10, 20], 1000)).toEqual([10, 20]); expect(shares([])).toEqual([])
  expect(shares([9e4, 9e4, 9e4]).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(40_000)
})
test('finding a tab: every word, titles first', () => {
  const l = [{ key: 1, url: 'https://docs.rs/tokio', title: 'Crates' }, { key: 2, url: 'https://a.b', title: 'Tokio guide' }, { key: 3, url: 'https://c.d', title: 'Else' }]
  expect(findTabs(l, 'tokio').map(t => t.key)).toEqual([2, 1]); expect(findTabs(l, 'tokio guide').map(t => t.key)).toEqual([2]); expect(findTabs(l, ' ').length).toBe(3)
})
test('note titles', () => { expect(noteTitle('A [[b]] #c / d', '')).toBe('A b c d'); expect(noteTitle('', 'https://www.a.b/x')).toBe('a.b') })
test('search tabs shortcut', () => { expect(shortcut(key('A', 'cs'))).toBe('searchTabs'); expect(shortcut(key('a', 'c'))).toBeNull() })
import { moreIcons } from './logic'
test('icons of websites have a limit, and the oldest go first', () => {
  let l: Record<string, string> = {}; for (let i = 0; i < 1000; i++) l = moreIcons(l, { [`site${i}`]: 'x' }, 300)
  expect(Object.keys(l)).toHaveLength(300); expect(l.site999).toBe('x'); expect(l.site699).toBeUndefined()
  expect(Object.keys(moreIcons({ a: '1', b: '2' }, { a: '3' }, 2))).toEqual(['b', 'a'])
})
