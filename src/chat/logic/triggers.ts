// Pure parsing for the composer's "@" and "/" menus.
export interface Trigger { kind: '@' | '/'; query: string; start: number; end: number }

/** The mention or slash command being typed at the caret. "/" only opens at the very start, "@" after a space. */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret)
  const slash = /^\/([^\s/]*)$/.exec(before)
  if (slash) return { kind: '/', query: slash[1], start: 0, end: caret }
  const at = /(^|[\s(])@([^\s@]*)$/.exec(before)
  if (at) return { kind: '@', query: at[2], start: caret - at[2].length - 1, end: caret }
  return null
}
export function replaceTrigger(text: string, t: Trigger, insert: string): { text: string; caret: number } {
  const after = text.slice(t.end), gap = insert && !/\s$/.test(insert) && !/^\s/.test(after) ? ' ' : ''
  return { text: text.slice(0, t.start) + insert + gap + after, caret: t.start + insert.length + (gap || /^\s/.test(after) ? 1 : 0) }
}

/** Higher is better, -1 = no match. Prefers file/word starts, then substrings, then letters in order. */
export function score(query: string, target: string): number {
  if (!query) return 0
  const q = query.toLowerCase(), t = target.toLowerCase(), name = t.slice(Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')) + 1)
  if (name === q) return 1000
  if (name.startsWith(q)) return 900 - Math.min(name.length, 200)
  const ni = name.indexOf(q)
  if (ni >= 0) return 700 - ni - Math.min(name.length, 200) / 10
  const i = t.indexOf(q)
  if (i >= 0) return 500 - Math.min(i, 200) - Math.min(t.length, 200) / 10
  let p = -1, gaps = 0
  for (const c of q) { const k = t.indexOf(c, p + 1); if (k < 0) return -1; if (p >= 0) gaps += k - p - 1; p = k }
  return Math.max(1, 300 - gaps * 4 - t.length / 10)
}
export function rank<T>(items: T[], query: string, text: (x: T) => string, limit = 8): T[] {
  if (!query) return items.slice(0, limit)
  return items.map(x => ({ x, s: score(query, text(x)) })).filter(r => r.s >= 0).sort((a, b) => b.s - a.s).slice(0, limit).map(r => r.x)
}
