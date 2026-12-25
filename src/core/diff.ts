// Line diff in TypeScript, used while the Rust core is switched off. Step for step the same as core/vision-core/src/diff.rs.
import type { DiffResult, DiffSide, Hunk } from '../lib/ipc'

/** More differences than this and the changed middle counts as one change; still exact, only coarser. */
const MAX_EDITS = 2000
/** Lines with their own endings, so joining them gives the text back byte for byte. */
export const splitLines = (t: string): string[] => t.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []

/** Marks removed lines of `a` and added lines of `b` (Myers). False when there are too many. */
function mark(a: number[], b: number[], gone: Uint8Array, made: Uint8Array): boolean {
  const n = a.length, m = b.length, max = Math.min(n + m, MAX_EDITS), v = new Int32Array(2 * max + 3), o = max + 1, trace: Int32Array[] = []
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = d === 0 ? 0 : k === -d || (k !== d && v[o + k - 1] < v[o + k + 1]) ? v[o + k + 1] : v[o + k - 1] + 1, y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[o + k] = x
      if (x < n || y < m) continue
      for (let e = d, q = k; e > 0; e--) {
        const p = trace[e - 1], at = (i: number) => p[i + e - 1], down = q === -e || (q !== e && at(q - 1) < at(q + 1)), from = down ? q + 1 : q - 1, px = at(from)
        if (down) made[px - from] = 1; else gone[px] = 1
        q = from
      }
      return true
    }
    trace.push(v.slice(o - d, o + d + 1))
  }
  return false
}

export function computeDiff(oldText: string, newText: string): DiffResult {
  if (oldText === newText) return { clean: true, hunks: [] }
  const a = splitLines(oldText), b = splitLines(newText)
  let s = 0, e = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  const ids = new Map<string, number>(), id = (l: string) => { const had = ids.get(l); if (had !== undefined) return had; ids.set(l, ids.size); return ids.size - 1 }
  const x = a.slice(s, a.length - e).map(id), y = b.slice(s, b.length - e).map(id), gone = new Uint8Array(x.length), made = new Uint8Array(y.length)
  if (!mark(x, y, gone, made)) { gone.fill(1); made.fill(1) }
  const hunks: Hunk[] = []
  for (let i = 0, j = 0; i < x.length || j < y.length;) {
    if (!gone[i] && !made[j]) { i++; j++; continue }
    const i0 = i, j0 = j
    while (gone[i] || made[j]) { if (gone[i]) i++; else j++ }
    hunks.push({ old_start: s + i0, old_lines: a.slice(s + i0, s + i), new_start: s + j0, new_lines: b.slice(s + j0, s + j) })
  }
  return { clean: false, hunks }
}

function swap(text: string, at: number, from: string[], to: string[]): string {
  const l = splitLines(text)
  if (at > l.length || from.some((t, i) => l[at + i] !== t)) throw new Error('That part of the file changed in the meantime.')
  return [...l.slice(0, at), ...to, ...l.slice(at + from.length)].join('')
}
/** The baseline with this change taken over. */
export const accept = (baseline: string, h: Hunk) => swap(baseline, h.old_start, h.old_lines, h.new_lines)
/** The current text with this change put back. */
export const revert = (current: string, h: Hunk) => swap(current, h.new_start, h.new_lines, h.old_lines)
export const applyHunk = (text: string, h: Hunk, side: DiffSide) => (side === 'accept' ? accept : revert)(text, h)
