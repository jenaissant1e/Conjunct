// Small line diff for tool rows and permission cards.
export interface DiffLine { type: 'same' | 'add' | 'del' | 'gap'; text: string; a?: number; b?: number }
const lines = (s: string) => { if (!s) return []; const l = s.replace(/\r\n/g, '\n').split('\n'); if (l[l.length - 1] === '') l.pop(); return l }

export function diffLines(oldText: string | null, newText: string): DiffLine[] {
  const a = lines(oldText ?? ''), b = lines(newText)
  let s = 0, e = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), out: DiffLine[] = []
  for (let i = 0; i < s; i++) out.push({ type: 'same', text: a[i], a: i + 1, b: i + 1 })
  if (x.length * y.length > 4_000_000) {          // too big to align line by line: show it as replaced
    x.forEach((t, i) => out.push({ type: 'del', text: t, a: s + i + 1 })); y.forEach((t, i) => out.push({ type: 'add', text: t, b: s + i + 1 }))
  } else {
    const w = y.length + 1, L = new Uint32Array((x.length + 1) * w)
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1])
    let i = 0, j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ type: 'same', text: x[i], a: s + i + 1, b: s + j + 1 }); i++; j++ }
      else if (i < x.length && (j >= y.length || L[(i + 1) * w + j] >= L[i * w + j + 1])) { out.push({ type: 'del', text: x[i], a: s + i + 1 }); i++ }
      else { out.push({ type: 'add', text: y[j], b: s + j + 1 }); j++ }
    }
  }
  for (let i = 0; i < e; i++) out.push({ type: 'same', text: a[a.length - e + i], a: a.length - e + i + 1, b: b.length - e + i + 1 })
  return out
}
/** Keeps `ctx` unchanged lines around each change; longer runs become one "gap" line. */
export function hunks(d: DiffLine[], ctx = 3): DiffLine[] {
  const near = new Uint8Array(d.length)
  d.forEach((l, i) => { if (l.type !== 'same') near.fill(1, Math.max(0, i - ctx), Math.min(d.length, i + ctx + 1)) })
  const out: DiffLine[] = []
  for (let i = 0; i < d.length; i++) {
    if (near[i]) { out.push(d[i]); continue }
    let j = i; while (j < d.length && !near[j]) j++
    if (j - i === 1) out.push(d[i]); else out.push({ type: 'gap', text: `${j - i} unchanged lines` })
    i = j - 1
  }
  return out
}
export const diffStat = (d: DiffLine[]) => ({ added: d.filter(l => l.type === 'add').length, removed: d.filter(l => l.type === 'del').length })
