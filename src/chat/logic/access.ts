// Permission modes and rules, as the interface shows them. The engine enforces both. Pure.
import type { Access, PermissionRule, Settings } from '../../lib/types'
export type Rule = Omit<PermissionRule, 'id'>
export const MODES: { id: Access; label: string; text: string }[] = [
  { id: 'read', label: 'Plan', text: 'Reads the project and makes a plan, but changes nothing.' },
  { id: 'ask', label: 'Ask', text: 'Asks before every edit and command.' },
  { id: 'edits', label: 'Accept edits', text: 'Edits files in the project freely and asks before anything else.' },
  { id: 'full', label: 'Full access', text: 'Changes files and runs commands without asking, unless a rule says otherwise.' },
]
export const modeOf = (a: Access) => MODES.find(m => m.id === a) ?? MODES[1]
/** Shift+Tab. Full access is never reached this way; leaving it goes to the safest mode. */
export const nextMode = (a: Access): Access => (a === 'read' ? 'ask' : a === 'ask' ? 'edits' : 'read')
/** Mode of a new session. Full access is only ever chosen by hand, so an old saved default of it counts as Ask. */
export const startMode = (s?: Pick<Settings, 'defaultAccess'> | null): Access => (!s || s.defaultAccess === 'full' ? 'ask' : s.defaultAccess)

/** The one place for this text: in Ask, Antigravity does not report file edits before it makes them. Empty strings remove it everywhere. */
export const ANTIGRAVITY_ASK = { note: 'Antigravity edits project files without asking.', undo: 'Undo and Review changes still work.' }
/** `undo`: checkpoints are on. */
export const accessNote = (a: Access, provider: string | undefined, undo: boolean) => (a === 'ask' && provider === 'antigravity' ? [ANTIGRAVITY_ASK.note, undo && ANTIGRAVITY_ASK.undo].filter(Boolean).join(' ') : '')

export const EFFECTS: { id: Rule['effect']; label: string }[] = [{ id: 'deny', label: 'Deny' }, { id: 'ask', label: 'Ask' }, { id: 'allow', label: 'Allow' }]
export const KINDS: { id: Rule['kind']; label: string; field: string; example: string; hint: string }[] = [
  { id: 'command', label: 'Command', field: 'Command', example: 'npm run *', hint: 'Use * for any text.' },
  { id: 'edit', label: 'File', field: 'Files', example: 'src/**', hint: 'A path inside the project. * is any name, ** any folders.' },
  { id: 'web', label: 'Site', field: 'Site', example: 'github.com', hint: 'Use *.example.com for every part of a site.' },
  { id: 'tool', label: 'Tool', field: 'Tool name', example: 'browser_open', hint: 'The name shown in the permission request. Use * for any text.' },
]
export const kindOf = (k: Rule['kind']) => KINDS.find(x => x.id === k)!
export const sortRules = <R extends Rule>(l: R[]): R[] => { const n = (r: R) => EFFECTS.findIndex(e => e.id === r.effect); return [...l].sort((a, b) => n(a) - n(b)) }
export const folderName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
const samePath = (a?: string, b?: string) => (a ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() === (b ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

export function cleanPattern(kind: Rule['kind'], raw: string) {
  const t = raw.trim()
  if (kind === 'edit') return t.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (kind === 'web') return t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase()
  return t
}
/** What is wrong with a rule, or null. `others` = the rules it joins (without itself). */
export function ruleProblem(r: Rule, others: Rule[]): string | null {
  const p = cleanPattern(r.kind, r.pattern)
  if (!p) return r.kind === 'web' && r.pattern.trim() ? 'Enter a site such as github.com.' : `Enter ${r.kind === 'command' ? 'a command' : r.kind === 'edit' ? 'a file or folder' : r.kind === 'web' ? 'a site' : 'a tool name'}.`
  if (p.length > 500) return 'This is too long. Use at most 500 characters.'
  if (/[\r\n\0]/.test(p)) return 'Use one line.'
  if (r.effect === 'allow' && /^[*\s]+$/.test(p) && (r.kind === 'command' || r.kind === 'tool')) return `This would allow every ${r.kind}. Choose Full access in the session instead.`
  if (r.kind === 'edit') {
    if (/^([a-z]:|\/|~)/i.test(p)) return 'Start from the project folder, for example src/**.'
    if (p.split('/').includes('..')) return 'A rule cannot reach outside the project folder.'
  }
  if (r.kind === 'web' && !/^(\*|(\*\.)?[a-z0-9\u0080-\uffff]([a-z0-9\u0080-\uffff.-]*[a-z0-9\u0080-\uffff])?(:\d{1,5})?)$/i.test(p)) return 'Enter a site such as github.com or *.example.com.'
  if (r.kind === 'tool' && /\s/.test(p)) return 'A tool name has no spaces.'
  const loose = r.kind === 'edit' || r.kind === 'web', key = (s: string) => (loose ? s.toLowerCase() : s)
  const twin = others.find(o => o.kind === r.kind && key(cleanPattern(o.kind, o.pattern)) === key(p) && samePath(o.project, r.project))
  return !twin ? null : twin.effect === r.effect ? 'You already have this rule.' : `Another rule already sets this to ${EFFECTS.find(e => e.id === twin.effect)!.label}. Edit that one instead.`
}
