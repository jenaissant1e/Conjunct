// Paths and tab addresses. Pure, and separate from lib.ts because the app frame needs them at start.
/* ---------- paths ---------- */
export const slash = (p: string) => p.replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')
/** The spelling Windows and the core use. */
export const win = (p: string) => slash(p).replace(/\//g, '\\')
/** Comparison key: Windows paths ignore case and slash direction. */
export const norm = (p: string) => slash(p).toLowerCase()
export const base = (p: string) => slash(p).split('/').pop() ?? p
export const parent = (p: string) => slash(p).split('/').slice(0, -1).join('/')
export const isAbs = (p: string) => /^([a-z]:[\\/]|[\\/]{1,2})/i.test(p)
export const join = (dir: string, name: string) => `${slash(dir)}/${slash(name).replace(/^\/+/, '')}`
export const inside = (root: string, p: string) => { const r = norm(root), x = norm(p); return x === r || x.startsWith(r + '/') }
export const rel = (root: string, p: string) => (inside(root, p) ? slash(p).slice(slash(root).length + 1) : slash(p))

/** Returns a reason the name cannot be used on Windows, or null. */
export function badName(name: string): string | null {
  const n = name.trim()
  if (!n) return 'Type a name.'
  if (/[<>:"|?*\\/\x00-\x1f]/.test(n)) return 'Names cannot contain \\ / : * ? " < > |'
  if (/[. ]$/.test(n)) return 'Names cannot end with a dot or a space.'
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) return `Windows reserves the name "${n}".`
  return null
}

/* ---------- tabs: file paths, plus addresses for the tabs that are not files ---------- */
export type Tab =
  | { kind: 'file'; path: string }
  | { kind: 'diff'; rel: string; staged: boolean }
  | { kind: 'review' | 'artifact'; id: string }
  | { kind: Fixed }
/** Tabs there is one of. */
export type Fixed = 'files' | 'changes' | 'terminal' | 'board' | 'preview' | 'eye' | 'side' | 'running' | 'agents' | 'artifacts'
const FIXED: Record<Fixed, string> = { files: 'Files', changes: 'Changes', terminal: 'Terminal', board: 'Tasks board', preview: 'Preview', eye: 'Eye', side: 'Side chat', running: 'Background tasks', agents: 'Agents', artifacts: 'Artifacts' }
export const FILES = 'vision:files', CHANGES = 'vision:changes', TERMINAL = 'vision:terminal', BOARD = 'vision:board', PREVIEW = 'vision:preview', EYE = 'vision:eye', SIDE = 'vision:side', RUNNING = 'vision:running', AGENTS = 'vision:agents', ARTIFACTS = 'vision:artifacts'
const REVIEW = 'vision:review:', ARTIFACT = 'vision:artifact:'
export const reviewTab = (checkpoint: string) => REVIEW + checkpoint
export const artifactTab = (id: string) => ARTIFACT + id
export const diffTab = (r: string, staged: boolean) => `vision:diff:${staged ? 'staged' : 'work'}:${r}`
export function parseTab(id: string): Tab {
  const name = id.startsWith('vision:') ? id.slice(7) : ''
  if (Object.hasOwn(FIXED, name)) return { kind: name as Fixed }
  if (id.startsWith(REVIEW)) return { kind: 'review', id: id.slice(REVIEW.length) }
  if (id.startsWith(ARTIFACT)) return { kind: 'artifact', id: id.slice(ARTIFACT.length) }
  const m = /^vision:diff:(staged|work):(.+)$/.exec(id)
  return m ? { kind: 'diff', staged: m[1] === 'staged', rel: m[2] } : { kind: 'file', path: id }
}
/** Chat has no file access, so only these can open beside a chat. */
export const inChat = (id: string) => ['eye', 'side', 'running', 'agents', 'artifacts', 'artifact'].includes(parseTab(id).kind)
export const addTab = (tabs: string[], id: string) => (tabs.includes(id) ? tabs : [...tabs, id])
/** Closing the tab in front shows its neighbour: the next one, or the one before at the end. */
export function dropTab(tabs: string[], active: string | null, id: string): { tabs: string[]; active: string | null } {
  const i = tabs.indexOf(id); if (i < 0) return { tabs, active }
  const l = tabs.filter(t => t !== id)
  return { tabs: l, active: active === id ? l[Math.min(i, l.length - 1)] ?? null : active }
}
/** What is worth reopening next time. Diffs and reviews belong to a moment, so they are not. */
export function keepTabs(tabs: unknown, active: unknown, chat: boolean): { tabs: string[]; active: string | null } {
  const l = (Array.isArray(tabs) ? tabs : []).filter((t): t is string => typeof t === 'string' && !!t).filter(t => { const k = parseTab(t).kind; return chat ? inChat(t) : k === 'file' ? !t.startsWith('vision:') : k !== 'diff' && k !== 'review' })
  const u = [...new Set(l)].slice(-30)
  return { tabs: u, active: typeof active === 'string' && u.includes(active) ? active : u[u.length - 1] ?? null }
}
/** One tab per real file: resolves relative paths against the root and drops duplicates. */
export function canonTabs(root: string, tabs: string[], active: string | null): { tabs: string[]; active: string | null } {
  const seen = new Map<string, string>()
  const fix = (t: string) => {
    if (parseTab(t).kind !== 'file') { if (!seen.has(t)) seen.set(t, t); return t }
    const full = win(isAbs(t) ? t : join(root, t)), k = norm(full)
    if (!seen.has(k)) seen.set(k, full)
    return seen.get(k)!
  }
  tabs.forEach(fix)
  const a = active === null ? null : fix(active)
  return { tabs: [...seen.values()], active: a }
}
/** Short names, with the folder added when two open files share a name. */
export function tabLabels(tabs: string[]): { name: string; hint: string }[] {
  const names = tabs.map(t => { const p = parseTab(t); return p.kind === 'file' ? base(p.path) : p.kind === 'diff' ? base(p.rel) : p.kind === 'review' ? 'Review changes' : p.kind === 'artifact' ? 'Artifact' : FIXED[p.kind] })
  return tabs.map((t, i) => {
    const p = parseTab(t)
    if (p.kind === 'diff') return { name: names[i], hint: p.staged ? 'ready to commit' : 'changes' }
    if (p.kind !== 'file') return { name: names[i], hint: '' }
    const twin = tabs.some((o, j) => j !== i && names[j] === names[i] && parseTab(o).kind === 'file')
    return { name: names[i], hint: twin ? base(parent(p.path)) : '' }
  })
}
