// Pure logic for showing what an AI changed: where the core's changes lie in the editor's text, and what is accepted.
import type { Hunk } from '../lib/ipc'
import { BASELINE_CHARS } from '../lib/limits'
import { decode, lineDiff } from './lib'
import type { Kept } from './reviewing'

/** Half-open, zero-based line ranges: old [a0,a1) became new [b0,b1). */
export interface Lines { a0: number; a1: number; b0: number; b1: number }
export const linesOf = (h: Hunk): Lines => ({ a0: h.old_start, a1: h.old_start + h.old_lines.length, b0: h.new_start, b1: h.new_start + h.new_lines.length })
const bare = (l: string) => l.replace(/[\r\n]+$/, '')
/** True when the words are the same and only the invisible line endings differ. */
export const onlyEndings = (h: Hunk) => h.old_lines.length === h.new_lines.length && h.old_lines.every((l, i) => bare(l) === bare(h.new_lines[i]))
/** The changes as positions in the two texts the editor shows (one kind of line ending, no byte order mark). */
export function positions(a: string, b: string, hunks: Hunk[]): { fromA: number; toA: number; fromB: number; toB: number }[] {
  const starts = (t: string) => { const l = [0]; for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) l.push(i + 1); return l }, sa = starts(a), sb = starts(b)
  const at = (l: number[], n: number, t: string) => l[n] ?? t.length
  return hunks.map(linesOf).map(r => ({ fromA: at(sa, r.a0, a), toA: at(sa, r.a1, a), fromB: at(sb, r.b0, b), toB: at(sb, r.b1, b) }))
}
/** What was accepted, newest last, per `checkpoint + file`. Too much text pushes out the oldest: its changes then ask for a review again. */
export type KeptList = [key: string, k: Kept][]
export function keep(l: KeptList, key: string, k: Kept | null, max = BASELINE_CHARS): KeptList {
  const out: KeptList = [...l.filter(([x]) => x !== key), ...(k ? [[key, k] as KeptList[number]] : [])], size = ([x, v]: KeptList[number]) => x.length + ('text' in v ? v.text : v.mark).length
  let n = out.reduce((t, e) => t + size(e), 0); while (out.length && n > max) { const e = out.shift(); if (e) n -= size(e) }
  return out
}
const slice = (raw: string, from: number, to: number) => decode(raw).text.split('\n').slice(from, to).join('\n')
export function changePrompt(rel: string, oldRaw: string, newRaw: string, r: Lines): string {
  const gone = r.b1 <= r.b0, from = gone ? r.a0 + 1 : r.b0 + 1, to = gone ? r.a1 : r.b1, d = lineDiff(slice(oldRaw, r.a0, r.a1), slice(newRaw, r.b0, r.b1))
  const body = d.length > 6000 ? d.slice(0, 6000) + '\n(cut here)' : d, fence = '`'.repeat(Math.max(3, ...(body.match(/`+/g) ?? []).map(x => x.length + 1)))
  return `About this change in \`${rel}\`, ${from === to ? `line ${from}` : `lines ${from} to ${to}`}${gone ? ' of the old version (removed)' : ''}:\n${fence}diff\n${body}\n${fence}\n\n`
}
