// Pure helpers for the Memory Vault. No DOM, no API: everything here is unit tested.
import type { NoteMeta } from '../lib/types'

export interface LinkRef { target: string; heading?: string; alias?: string }
/** "[[Target#Heading|Alias]]" without the brackets. */
export const parseLink = (inner: string): LinkRef => {
  const [head, ...rest] = inner.split('|'), alias = rest.join('|').trim()
  const [target, ...h] = head.split('#')
  return { target: target.trim(), heading: h.join('#').trim() || undefined, alias: alias || undefined }
}
const norm = (s: string) => s.trim().toLowerCase().replace(/\\/g, '/').replace(/\.md$/, '')
export function resolveLink<N extends Pick<NoteMeta, 'id' | 'title'>>(notes: N[], target: string): N | undefined {
  const t = norm(target)
  if (!t) return undefined
  return notes.find(n => norm(n.id) === t) ?? notes.find(n => norm(n.title) === t) ?? notes.find(n => norm(n.id).split('/').pop() === t)
}

/** Splits YAML frontmatter from the body. `head` keeps its fences and line break, so head + body === text. */
export function splitFrontmatter(text: string): { head: string; body: string } {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  return m ? { head: m[0], body: text.slice(m[0].length) } : { head: '', body: text }
}

/** Marks which lines sit inside a fenced code block (fences included). */
function fenced(lines: string[]): boolean[] {
  let fence = ''
  return lines.map(l => {
    const m = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(l)
    if (!fence) { if (m) { fence = m[1]; return true } return false }
    if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = ''
    return true
  })
}

export interface Heading { level: number; text: string; line: number }
export function outline(text: string): Heading[] {
  const { head, body } = splitFrontmatter(text), offset = head ? head.split('\n').length - 1 : 0
  const lines = body.split('\n'), skip = fenced(lines)
  return lines.flatMap((l, i) => {
    const m = skip[i] ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l)
    return m ? [{ level: m[1].length, text: plain(m[2]), line: i + offset }] : []
  })
}
/** Inline Markdown to plain words. */
export const plain = (s: string) => s.replace(/!?\[\[([^\]]+)\]\]/g, (_, x) => { const l = parseLink(x); return l.alias ?? l.target })
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]+/g, '').trim()

const TASK = /^(\s*(?:>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s)/
const taskLines = (text: string) => { const lines = text.split('\n'), skip = fenced(lines); return lines.flatMap((l, i) => (!skip[i] && TASK.test(l) ? [i] : [])) }
export const countTasks = (text: string) => taskLines(splitFrontmatter(text).body).length
/** Flips the nth checkbox of the note, leaving every other character alone. */
export function toggleTask(text: string, n: number): string {
  const { head, body } = splitFrontmatter(text), at = taskLines(body)[n]
  if (at === undefined) return text
  const lines = body.split('\n')
  lines[at] = lines[at].replace(TASK, (_, a, mark, b) => a + (mark === ' ' ? 'x' : ' ') + b)
  return head + lines.join('\n')
}

interface Hunk { start: number; end: number; lines: string[] }
function hunk(base: string[], next: string[]): Hunk | null {
  let a = 0
  while (a < base.length && a < next.length && base[a] === next[a]) a++
  if (a === base.length && a === next.length) return null
  let b = 0
  while (b < base.length - a && b < next.length - a && base[base.length - 1 - b] === next[next.length - 1 - b]) b++
  return { start: a, end: base.length - b, lines: next.slice(a, next.length - b) }
}
/** Combines your unsaved edit with one written meanwhile by an AI. null when both touched the same lines. */
export function merge3(base: string, mine: string, theirs: string): string | null {
  if (mine === theirs || theirs === base) return mine
  if (mine === base) return theirs
  const lines = base.split('\n'), m = hunk(lines, mine.split('\n')), t = hunk(lines, theirs.split('\n'))
  if (!m) return theirs
  if (!t) return mine
  const inserts = m.start === m.end && t.start === t.end && m.start === t.start
  if (!inserts && !(m.end <= t.start || t.end <= m.start)) return null
  const [first, second] = m.start < t.start || (m.start === t.start && m.end <= t.start) ? [m, t] : [t, m]
  return [...lines.slice(0, first.start), ...first.lines, ...lines.slice(first.end, second.start), ...second.lines, ...lines.slice(second.end)].join('\n')
}

export interface Folder { name: string; path: string; folders: Folder[]; notes: NoteMeta[] }
export function tree(notes: NoteMeta[]): Folder {
  const root: Folder = { name: '', path: '', folders: [], notes: [] }
  for (const n of notes) {
    let at = root
    for (const part of n.folder.split('/').filter(Boolean)) {
      const path = at.path ? `${at.path}/${part}` : part
      let next = at.folders.find(f => f.path === path)
      if (!next) at.folders.push((next = { name: part, path, folders: [], notes: [] }))
      at = next
    }
    at.notes.push(n)
  }
  const sort = (f: Folder) => { f.folders.sort((a, b) => a.name.localeCompare(b.name)); f.notes.sort((a, b) => a.title.localeCompare(b.title)); f.folders.forEach(sort) }
  sort(root)
  return root
}
export const folderCount = (f: Folder): number => f.notes.length + f.folders.reduce((n, x) => n + folderCount(x), 0)
export function tagCounts(notes: NoteMeta[]): { tag: string; count: number }[] {
  const c = new Map<string, number>()
  for (const n of notes) for (const t of new Set(n.tags)) c.set(t, (c.get(t) ?? 0) + 1)
  return [...c].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

/** Subsequence score, higher is better, -1 for no match. Whole-word and prefix hits win. */
export function score(query: string, text: string): number {
  const q = query.trim().toLowerCase(), t = text.toLowerCase()
  if (!q) return 0
  const at = t.indexOf(q)
  if (at >= 0) return 1000 - at - t.length * 0.1 + (at === 0 ? 500 : /\W/.test(t[at - 1]) ? 250 : 0)
  let i = 0, gaps = 0, last = -1
  for (let j = 0; j < t.length && i < q.length; j++) if (t[j] === q[i]) { if (last >= 0) gaps += j - last - 1; last = j; i++ }
  return i === q.length ? Math.max(1, 200 - gaps * 4 - t.length * 0.1) : -1
}
export function rank<N extends Pick<NoteMeta, 'title' | 'folder' | 'mtime'>>(notes: N[], query: string, limit = 50): N[] {
  if (!query.trim()) return [...notes].sort((a, b) => b.mtime - a.mtime).slice(0, limit)
  return notes.map(n => ({ n, s: Math.max(score(query, n.title), score(query, `${n.folder}/${n.title}`) * 0.6) }))
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s || b.n.mtime - a.n.mtime).slice(0, limit).map(x => x.n)
}

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export interface Template { id: string; label: string; folder: string; hint: string; title: (d: Date) => string; text: (d: Date) => string }
export const TEMPLATES: Template[] = [
  { id: 'decision', label: 'Decision', folder: 'Decisions', hint: 'What was chosen and why', title: () => '', text: d => `#decision\n\nDecided on ${day(d)}.\n\n## What we chose\n\n\n## Why\n\n\n## What we ruled out\n\n- \n` },
  { id: 'meeting', label: 'Meeting', folder: 'Meetings', hint: 'Notes and next steps', title: d => `Meeting ${day(d)}`, text: d => `#meeting\n\n${day(d)}, with \n\n## Notes\n\n- \n\n## Next steps\n\n- [ ] \n` },
  { id: 'bug', label: 'Bug', folder: 'Bugs', hint: 'What broke and how it was fixed', title: () => '', text: () => `#bug\n\n## What happens\n\n\n## Steps to see it\n\n1. \n\n## Cause\n\n\n## Fix\n\n- [ ] \n` },
  { id: 'idea', label: 'Idea', folder: 'Ideas', hint: 'Something to try later', title: () => '', text: () => `#idea\n\n## The idea\n\n\n## Why it helps\n\n\n## First step\n\n- [ ] \n` },
]
/** Windows forbids these in file names; a note title becomes a file name. */
export function titleProblem(title: string): string | null {
  const t = title.trim()
  if (!t) return 'Give the note a title.'
  if (/[\\/:*?"<>|#^[\]]/.test(t)) return 'A title can\'t contain \\ / : * ? " < > | # ^ [ or ].'
  if (t.length > 120) return 'Keep the title under 120 characters.'
  return null
}
export const ago = (ms: number, now = Date.now()): string => {
  const s = Math.max(0, (now - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) { const d = Math.floor(s / 86400); return d === 1 ? 'yesterday' : `${d} days ago` }
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(ms).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' })
}
