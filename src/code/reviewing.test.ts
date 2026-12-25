import { beforeEach, expect, test } from 'bun:test'
import { applyHunk, computeDiff } from '../core/diff'
import type { GitFile } from '../lib/types'
import { CHANGED, createReview, leftOf, type Deps, type Kept, type Reviewing } from './reviewing'

let before: Record<string, string>, disk: Record<string, string>, open: Record<string, string>, kept: Map<string, Kept>, bad: Record<string, string>, computed: string[], meanwhile: (() => void) | null, r: Reviewing
const changed = (): GitFile[] => [...new Set([...Object.keys(before), ...Object.keys(disk)])].filter(k => before[k] !== disk[k]).map(rel => ({ rel, path: rel, status: !(rel in disk) ? 'deleted' : !(rel in before) ? 'added' : 'modified', staged: false, added: 1, removed: 1 }))
const deps: Deps = {
  changes: async () => changed(), pathOf: f => f.rel, dirty: () => Object.keys(open), unsaved: p => open[p] ?? null, edit: (p, t) => { open[p] = t },
  diff: async rel => { if (bad[rel]) throw new Error(bad[rel]); return { oldText: before[rel] ?? '', newText: disk[rel] ?? '', binary: rel.endsWith('.png'), mtime: (disk[rel] ?? '').length } },
  write: async (p, t, m) => { meanwhile?.(); if (m !== undefined && m !== (disk[p] ?? '').length) throw new Error('was changed by something else'); disk[p] = t },
  restore: async rels => { for (const x of rels) { if (x in before) disk[x] = before[x]; else delete disk[x] } },
  compute: async (a, b) => { computed.push(b); return computeDiff(a, b) }, apply: async (t, h, side) => applyHunk(t, h, side),
  kept: { get: rel => kept.get(rel), set: (rel, k) => { if (k) kept.set(rel, k); else kept.delete(rel) }, rels: () => [...kept].filter(([, k]) => 'text' in k).map(([rel]) => rel) },
}
const text = (n: number, end = '\n') => Array.from({ length: n }, (_, i) => `line ${i}${end}`).join('')
const st = () => r.store.getState(), left = () => leftOf(st().rows), hunk = (i: number) => { const h = st().open?.hunks[i]; if (!h) throw new Error(`no hunk ${i}`); return h }
beforeEach(async () => {
  const a = text(30); before = { 'a.ts': a, 'gone.ts': 'x\n' }; disk = { 'a.ts': a.replace('line 0\n', 'FIRST\r\n').replace('line 15\n', '').replace('line 29\n', 'last'), 'new.ts': 'n\n' }
  open = {}; kept = new Map(); bad = {}; computed = []; meanwhile = null; r = createReview(deps); await r.list()
})
test('every change is counted, file by file', () => {
  expect(st().rows?.map(x => `${x.rel}:${x.left}`)).toEqual(['a.ts:3', 'gone.ts:1', 'new.ts:1']); expect(left()).toBe(5); expect(st().sel).toBe('a.ts')
})
test('reverting one change leaves the others, and every other byte, alone', async () => {
  const was = disk['a.ts']; await r.revert(hunk(1))
  expect(disk['a.ts']).toBe(was.replace('line 14\n', 'line 14\nline 15\n')); expect(st().open?.hunks).toHaveLength(2)
  await r.revert(hunk(0)); await r.revert(hunk(0)); expect(disk['a.ts']).toBe(before['a.ts']); expect(st().rows?.some(x => x.rel === 'a.ts' && x.left)).toBe(false)
})
test('an accepted change leaves the review and moves the baseline, not the file', async () => {
  const was = disk['a.ts']; await r.accept(hunk(0)); expect(disk['a.ts']).toBe(was); expect(left()).toBe(4)
  // Edited again later: only the new edit shows, also in a review opened afresh.
  disk['a.ts'] = was.replace('line 5\n', 'five\n'); const again = createReview(deps); await again.list()
  expect(again.store.getState().open?.hunks.map(h => h.new_lines.join(''))).toEqual(['five\n', '', 'last'])
})
test('accept all: nothing left, everything clean', async () => {
  await r.acceptFiles(['a.ts', 'gone.ts', 'new.ts']); expect(left()).toBe(0); expect(st().open?.hunks).toEqual([]); const again = createReview(deps); await again.list(); expect(leftOf(again.store.getState().rows)).toBe(0)
})
test('revert all keeps what was accepted before', async () => {
  await r.accept(hunk(0)); await r.revertFiles(['a.ts', 'gone.ts', 'new.ts'])
  expect(disk).toEqual({ 'a.ts': before['a.ts'].replace('line 0\n', 'FIRST\r\n'), 'gone.ts': 'x\n' }); expect(left()).toBe(0)
})
test('a new or deleted file is one change: the file itself', async () => {
  r.select('new.ts'); await r.refresh('new.ts'); await r.revert(hunk(0)); expect('new.ts' in disk).toBe(false)
  r.select('gone.ts'); await r.refresh('gone.ts'); await r.revert(hunk(0)); expect(disk['gone.ts']).toBe('x\n')
})
test('the editor counts, saved or not; reverting there does not touch the disk', async () => {
  const was = disk['a.ts']; open['a.ts'] = was.replace('line 5\n', 'five\n'); await r.refresh('a.ts'); expect(st().open?.hunks).toHaveLength(4)
  await r.revert(hunk(1)); expect(open['a.ts']).toBe(was); expect(disk['a.ts']).toBe(was)
})
test('a file that only the editor changed shows up, and is clean again after undoing', async () => {
  before['b.ts'] = disk['b.ts'] = 'b\n'; open['b.ts'] = 'B\n'; await r.list(() => false); expect(st().rows?.find(x => x.rel === 'b.ts')?.left).toBe(1)
  delete open['b.ts']; await r.refresh('b.ts'); expect(st().rows?.find(x => x.rel === 'b.ts')?.left).toBe(0)
})
test('a file that cannot be read has its error in its row and does not stop the others', async () => {
  bad['a.ts'] = "Couldn't read a.ts: Access is denied."; const x = createReview(deps); await x.list()
  expect(x.store.getState().rows?.map(f => [f.rel, f.left, f.error])).toEqual([['a.ts', 0, "Couldn't read a.ts: Access is denied."], ['gone.ts', 1, undefined], ['new.ts', 1, undefined]])
  delete bad['a.ts']; await x.refresh('a.ts'); expect(x.store.getState().rows?.[0]).toMatchObject({ left: 3, error: undefined })
})
test('pictures count as one change and can be accepted', async () => {
  before['p.png'] = 'a'; disk['p.png'] = 'bcd'; await r.list(); const pic = () => st().rows?.find(x => x.rel === 'p.png')
  expect(pic()).toMatchObject({ left: 1, opaque: true }); await r.acceptFiles(['p.png']); expect(pic()?.left).toBe(0); disk['p.png'] = 'other'; await r.refresh('p.png'); expect(pic()?.left).toBe(1)
})
test('nothing is overwritten when the file changed in the meantime', async () => {
  const h = hunk(0); disk['a.ts'] += 'more\n'; const now = disk['a.ts']; await expect(r.revert(h)).rejects.toThrow(CHANGED); expect(disk['a.ts']).toBe(now)
  const h2 = hunk(0); meanwhile = () => { meanwhile = null; disk['a.ts'] += 'again\n' }; await expect(r.revert(h2)).rejects.toThrow(CHANGED); expect(disk['a.ts']).toEndWith('again\n'); expect(st().busy).toBe(false)
})
test('the same text is not compared twice', async () => { const n = computed.length; await r.refresh('a.ts'); await r.refresh('a.ts'); expect(computed.length).toBe(n) })
test('any mix of line endings, byte order mark and missing last newline survives accepting and reverting, in any order', async () => {
  let seed = 11; const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n, end = () => ['\n', '\r\n', '\r\n', '\n'][rnd(4)], line = () => ['a', 'b', '', 'é 你', '  x\ty'][rnd(5)]
  const make = () => (rnd(3) ? '' : '\ufeff') + Array.from({ length: rnd(12) }, () => line() + end()).join('') + (rnd(2) ? 'no newline at the end' : '')
  for (let round = 0; round < 300; round++) {
    before = { 'a.ts': make() }; disk = { 'a.ts': make() }; kept = new Map(); open = {}; r = createReview(deps); await r.list(); const old = before['a.ts'], cur = disk['a.ts']
    if (old === cur) { expect(st().rows).toEqual([]); continue }
    const accepting = round % 2 === 0, size = () => (st().open?.hunks ?? []).reduce((n, h) => n + h.old_lines.length + h.new_lines.length, 0); expect(left()).toBeGreaterThan(0)
    // Repeated lines can be grouped differently afterwards, but what is left to decide is exactly the rest.
    while (left()) { const h = hunk(rnd(left())), n = size(), base = st().open?.base ?? '', now = st().open?.cur ?? ''; await (accepting ? r.accept(h) : r.revert(h)); expect(size()).toBe(n - h.old_lines.length - h.new_lines.length); expect([st().open?.base, st().open?.cur]).toEqual(accepting ? [applyHunk(base, h, 'accept'), now] : [base, applyHunk(now, h, 'revert')]) }
    if (accepting) { expect(kept.get('a.ts')).toEqual({ text: cur }); expect(disk['a.ts']).toBe(cur) } else expect(disk['a.ts']).toBe(old)
  }
})
test('mixed: what is accepted stays, what is reverted goes, and the badge ends at 0', async () => {
  await r.accept(hunk(1)); await r.revert(hunk(0)); await r.revert(hunk(0)); expect(disk['a.ts']).toBe(before['a.ts'].replace('line 15\n', '')); expect(kept.get('a.ts')).toEqual({ text: disk['a.ts'] }); expect(st().rows?.[0].left).toBe(0)
})
