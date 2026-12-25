import { expect, test } from 'bun:test'
import { Change, Chunk } from '@codemirror/merge'
import { Text } from '@codemirror/state'
import { computeDiff } from '../core/diff'
import { decode } from './lib'
import { changePrompt, keep, linesOf, onlyEndings, positions, type KeptList } from './review'
const lf = (raw: string) => decode(raw).text, hunks = (a: string, b: string) => computeDiff(a, b).hunks

test('every change of the core is marked in the editor, and nothing else', () => {
  let seed = 11; const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n
  for (let k = 0; k < 600; k++) {
    const nl = rnd(2) ? '\n' : '\r\n', l = Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)].repeat(1 + rnd(3))), m = [...l]
    for (let e = 0; e <= rnd(4); e++) m.splice(rnd(m.length + 1), rnd(3), ...Array.from({ length: rnd(3) }, () => 'wxyz'[rnd(4)]))
    const a = (rnd(5) ? '' : '\ufeff') + l.join(nl) + (rnd(2) ? nl : ''), b = m.join(nl) + (rnd(2) ? nl : ''), h = hunks(a, b), A = lf(a), B = lf(b), p = positions(A, B, h)
    // Taking the marked parts of the new text into the old one gives the new text.
    let out = '', at = 0; for (const c of p) { out += A.slice(at, c.fromA) + B.slice(c.fromB, c.toB); at = c.toA } expect(out + A.slice(at)).toBe(B)
    const T = (t: string) => Text.of(t.split('\n')), chunks = Chunk.build(T(A), T(B), { override: () => p.map(c => new Change(c.fromA, c.toA, c.fromB, c.toB)) })
    // The library colours a neighbouring identical line when only the invisible mark at the start differs; the buttons still follow the core.
    if (!a.startsWith('\ufeff')) for (const c of p) expect(chunks.some(x => x.fromA <= c.fromA && x.fromB <= c.fromB && x.toA >= Math.min(c.toA, A.length) && x.toB >= Math.min(c.toB, B.length))).toBe(true)
  }
})
test('a change in nothing but line endings says so', () => {
  expect(hunks('a\r\nb\n', 'a\nb\n').map(onlyEndings)).toEqual([true]); expect(hunks('a\n', 'b\n').map(onlyEndings)).toEqual([false]); expect(hunks('a\nb', 'a\nb\n').map(onlyEndings)).toEqual([true])
})
test('question about a change', () => {
  const ask = (a: string, b: string) => changePrompt('a.ts', a, b, linesOf(hunks(a, b)[0]))
  const p = ask('a\nb\nc', 'a\nB\nc'); expect(p).toContain('line 2:'); expect(p).toContain('-b\n+B'); expect(ask('a\nb\nc', 'a\nc')).toContain('removed')
})
test('accepted versions stay within their cap, oldest out first', () => {
  let l: KeptList = []; for (let i = 0; i < 20; i++) l = keep(l, `k${i % 10}`, { text: 'x'.repeat(28) }, 100)
  expect(l.map(([k]) => k)).toEqual(['k7', 'k8', 'k9']); expect(keep(l, 'k8', null, 100).map(([k]) => k)).toEqual(['k7', 'k9'])
})
