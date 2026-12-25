// Which messages are on the page. Everything else is empty space of the same height, so long chats cost no more than short ones.
import type { Message } from '../../lib/types'

/** Space between two messages (gap of .ch-col) and a first guess for a height nobody has measured. */
export const GAP = 14, GUESS = 180
/** Where each message starts, and after the last one the whole height. */
export function offsetsOf(ids: string[], heights: ReadonlyMap<string, number>): Float64Array {
  let sum = 0, n = 0; for (const id of ids) { const h = heights.get(id); if (h !== undefined) { sum += h; n++ } }
  const guess = n ? sum / n : GUESS, out = new Float64Array(ids.length + 1)
  for (let i = 0; i < ids.length; i++) out[i + 1] = out[i] + (heights.get(ids[i]) ?? guess) + GAP
  return out
}
/** The message at a height. */
function at(o: Float64Array, y: number): number { let lo = 0, hi = Math.max(0, o.length - 2); while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (o[mid] <= y) lo = mid; else hi = mid - 1 } return lo }
export interface Range { from: number; to: number }
/** What is visible plus `extra` messages on both sides; `to` is one past the last. */
export function rangeOf(o: Float64Array, top: number, height: number, extra: number): Range {
  const n = o.length - 1; if (n <= 0) return { from: 0, to: 0 }
  return { from: Math.max(0, at(o, Math.max(0, top)) - extra), to: Math.min(n, at(o, Math.max(0, top + height)) + 1 + extra) }
}
/** False while enough is still built around what is visible, so that not every scroll step draws again. */
export function needsMove(now: Range, want: Range, n: number, extra: number): boolean {
  const slack = Math.ceil(extra / 2)
  return (now.from > 0 && now.from > want.from + slack) || (now.to < n && now.to < want.to - slack) || want.from - now.from > extra || now.to - want.to > extra
}
export type Slot = { i: number } | { space: number; key: string }
/** The window, single messages kept outside it, and the empty space between them. */
export function slotsOf(o: Float64Array, r: Range, keep: Iterable<number>): Slot[] {
  const n = o.length - 1, set = new Set<number>(); for (let i = r.from; i < Math.min(r.to, n); i++) set.add(i); for (const i of keep) if (i >= 0 && i < n) set.add(i)
  const out: Slot[] = []; let next = 0
  // A gap is one flex item, so one GAP of its height comes from the layout itself.
  const space = (to: number) => { if (to > next) out.push({ space: o[to] - o[next] - GAP, key: `space-${next === 0 ? 'top' : next}` }) }
  for (const i of [...set].sort((a, b) => a - b)) { space(i); out.push({ i }); next = i + 1 }
  space(n); return out
}

const bare = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const words = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(words).join(' ') : v && typeof v === 'object' ? Object.values(v).map(words).join(' ') : '')
/** Messages that can contain the words searched for, newest `max`. Marks such as ** are ignored, because the page does not show them. */
export function candidates(l: Message[], query: string, max: number): number[] {
  const raw = query.trim().toLowerCase(), q = bare(raw); if (!raw) return []
  const out: number[] = []
  for (let i = l.length - 1; i >= 0 && out.length < max; i--) { const t = words(l[i].parts); if (q ? bare(t).includes(q) : t.toLowerCase().includes(raw)) out.push(i) }
  return out.reverse()
}
