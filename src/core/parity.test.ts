// The same cases run against the Rust core in core/vision-core/tests/parity.rs. Both must give exactly these results.
import { describe, expect, test } from 'bun:test'
import diffs from '../../core/fixtures/diff.json'
import presetCases from '../../core/fixtures/presets.json'
import queueCases from '../../core/fixtures/queue.json'
import { accept, computeDiff, revert } from './diff'
import * as P from './presets'
import * as Q from './queue'
import type { Hunk, QueuedMessage } from '../lib/ipc'

describe('diff', () => {
  for (const c of diffs) test(c.name, () => {
    const d = computeDiff(c.old, c.new)
    expect(d).toEqual({ clean: c.hunks.length === 0, hunks: c.hunks })
    for (const h of d.hunks) {
      expect(computeDiff(accept(c.old, h), c.new).hunks.length).toBe(d.hunks.length - 1)
      expect(computeDiff(c.old, revert(c.new, h)).hunks.length).toBe(d.hunks.length - 1)
    }
  })
  test('accepting or reverting everything in any order is exact', () => {
    let seed = 11; const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n, ends = ['\n', '\r\n', '\r']
    const make = () => Array.from({ length: rnd(14) }, () => 'abcd'[rnd(4)] + ends[rnd(3)]).join('') + (rnd(2) ? 'tail' : '')
    const drain = (a: string, b: string, step: (a: string, b: string, h: Hunk) => [string, string]) => {
      for (let n = 0; n < 60; n++) { const { hunks } = computeDiff(a, b); if (!hunks.length) return [a, b]; [a, b] = step(a, b, hunks[rnd(hunks.length)]) }
      throw new Error('never became clean')
    }
    for (let k = 0; k < 400; k++) {
      const a = make(), b = make()
      expect(drain(a, b, (x, y, h) => [accept(x, h), y])[0]).toBe(b); expect(drain(a, b, (x, y, h) => [x, revert(y, h)])[1]).toBe(a)
    }
  })
  test('texts that share nothing stay exact and fast', () => {
    const a = Array.from({ length: 9000 }, (_, i) => `a${i}\n`).join(''), b = Array.from({ length: 9000 }, (_, i) => `b${i}\n`).join(''), t = performance.now(), d = computeDiff(a, b)
    expect(d.hunks.length).toBe(1); expect(accept(a, d.hunks[0])).toBe(b); expect(performance.now() - t).toBeLessThan(2000)
  })
  test('a hunk that no longer fits is refused', () => expect(() => accept('x\n', { old_start: 0, old_lines: ['y\n'], new_start: 0, new_lines: [] })).toThrow('changed in the meantime'))
})

const seeded = (id: string): QueuedMessage => ({ id, conversation_id: id[0], text: id, attachments: [], created_at: '2026-01-01T00:00:00.000Z', status: 'queued' })
const brief = (m: QueuedMessage) => [m.id, m.status, m.text, ...(m.error ? [m.error] : [])].join(':')
describe('queue', () => {
  for (const c of queueCases) test(c.name, () => {
    const run = () => {
      const l = (c.ops as Q.QueueOp[]).reduce(Q.apply, (c.seed ?? []).map(seeded))
      return c.restart ? Q.parse(Q.format(l)) : l
    }
    if (c.error) return expect(run).toThrow(c.error)
    const l = run()
    for (const [id, want] of Object.entries(c.expect ?? {})) expect(Q.of(l, id).map(brief)).toEqual(want as string[])
  })
})

describe('presets', () => {
  for (const c of presetCases) test(c.name, () => {
    let ids = 0, times = 0, report: unknown
    const make: P.Make = { id: () => `n${++ids}`, now: () => `t${++times}` }
    const run = () => {
      const f = P.parse(c.file ?? null, make); expect(f.damaged).toBe(!!c.damaged)
      return (c.ops as P.PresetOp[]).reduce((l, op) => { if (op.op !== 'import') return P.apply(l, op, make); const r = P.importText(l, op.text, make); report = { added: r.added, skipped: r.skipped, errors: r.errors }; return r.own }, f.own)
    }
    if (c.error) return expect(run).toThrow(c.error)
    expect(run()).toEqual(c.expect ?? []); if (c.report) expect(report).toEqual(c.report)
  })
  test('what is written can be read again', () => {
    const make: P.Make = { id: () => 'n', now: () => 't' }, l = P.apply([], { op: 'save', draft: { title: 'A', body: 'b', tags: ['x'] } }, make)
    expect(P.parse(P.format(l), make)).toEqual({ own: l, damaged: false })
  })
})
