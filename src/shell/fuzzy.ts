/** Fuzzy matching for the palette. Plain substring matches beat scattered letters; file names beat folders. */
const edge = (t: string, i: number) => i === 0 || /[\s/\\._\-:(]/.test(t[i - 1])
/** Score of q (lower case, no spaces around) in t (lower case); 0 = no match. `from` = where the file name starts. */
export function score(q: string, t: string, from = 0): number {
  if (!q) return 1
  let i = t.indexOf(q, from); if (i < 0 && from) i = t.indexOf(q)
  if (i >= 0) return 1000 + (i >= from && from ? 220 : 0) + (i === from ? 200 : edge(t, i) ? 120 : 0) + Math.max(0, 100 - (t.length - q.length)) - Math.min(i, 60) * .5
  const s = from ? seq(q, t, from) : 0
  return s ? s + 150 : seq(q, t, 0)
}
function seq(q: string, t: string, start: number): number {
  let i = start - 1, run = 0, sc = 0
  for (let k = 0; k < q.length; k++) {
    const c = q[k]; if (c === ' ') { run = 0; continue }
    const n = t.indexOf(c, i + 1); if (n < 0) return 0
    run = n === i + 1 && k ? run + 1 : 0
    sc += 10 + run * 12 + (edge(t, n) ? 24 : 0) - Math.min(n - i - 1, 12); i = n
  }
  const s = sc / q.length * 10 - Math.min(t.length, 100) * .4
  return s > 60 ? s : 0
}
/** Letters to highlight, for the few rows on screen. */
export function marks(q: string, t: string, from = 0): number[] {
  if (!q) return []
  let i = t.indexOf(q, from); if (i < 0) i = t.indexOf(q)
  if (i >= 0) return Array.from(q, (_, k) => i + k)
  for (const start of from ? [from, 0] : [0]) {
    const out: number[] = []; let p = start - 1
    for (const c of q) { if (c === ' ') continue; p = t.indexOf(c, p + 1); if (p < 0) break; out.push(p) }
    if (p >= 0) return out
  }
  return []
}
/** Best `max` of `items`, highest first, without sorting everything. */
export function top<X>(items: X[], sc: (x: X) => number, max: number): { x: X; s: number }[] {
  const out: { x: X; s: number }[] = []
  for (const x of items) {
    const s = sc(x); if (!s || (out.length === max && s <= out[max - 1].s)) continue
    let i = out.length; while (i > 0 && out[i - 1].s < s) i--
    out.splice(i, 0, { x, s }); if (out.length > max) out.pop()
  }
  return out
}
