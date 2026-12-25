// How each AI's own app words its work. Pure.
import type { ProviderId, ToolCall } from '../../lib/types'

export type Flavor = ProviderId
type Kind = ToolCall['kind']
const many = (n: number, one: string, more: string) => (n === 1 ? one : `${n} ${more}`)
const up = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const file = (t: ToolCall) => (t.diff?.path ?? t.paths[0] ?? '').split(/[\\/]/).pop() ?? ''
export const running = (t: ToolCall) => t.status === 'running' || t.status === 'pending'

const DONE: Record<Kind, (n: number) => string> = { execute: n => `ran ${many(n, 'a command', 'commands')}`, read: n => `read ${many(n, 'a file', 'files')}`, edit: n => `edited ${many(n, 'a file', 'files')}`, delete: n => `deleted ${many(n, 'a file', 'files')}`, move: n => `moved ${many(n, 'a file', 'files')}`, search: n => `searched ${n === 1 ? 'the code' : `the code ${n} times`}`, fetch: n => `opened ${many(n, 'a page', 'pages')}`, think: () => 'thought it over', other: n => `used ${many(n, 'a tool', 'tools')}` }
const NOW: Record<Kind, string> = { execute: 'Running a command', read: 'Reading a file', edit: 'Editing a file', delete: 'Deleting a file', move: 'Moving a file', search: 'Searching the code', fetch: 'Opening a page', think: 'Thinking it over', other: 'Using a tool' }
/** Claude: one quiet line for everything done in a row. "Ran 2 commands, edited a file" */
export function claudeLine(l: ToolCall[]): string {
  const now = l.find(running); if (now) return NOW[now.kind]
  if (l.length === 1 && l[0].kind === 'other' && l[0].title) return `Used ${l[0].title}`
  const n = new Map<Kind, number>(); for (const t of l) n.set(t.kind, (n.get(t.kind) ?? 0) + 1)
  return up([...n].map(([k, c]) => DONE[k](c)).join(', '))
}
/** Antigravity counts what it looked at in a row: "Explored file", "Explored 3 files, 1 search". Everything else is a step of its own. */
export function antigravitySteps(l: ToolCall[]): ToolCall[][] {
  const out: ToolCall[][] = [], looks = (t: ToolCall) => t.kind === 'read' || t.kind === 'search'
  for (const t of l) { const last = out[out.length - 1]; if (last && looks(t) && looks(last[0])) last.push(t); else out.push([t]) }
  return out
}
export function exploredLine(l: ToolCall[]): string {
  const now = l.some(running), files = l.filter(t => t.kind === 'read').length, finds = l.length - files, w = now ? 'Exploring' : 'Explored'
  return `${w} ${[files && (files === 1 ? (finds ? '1 file' : 'file') : `${files} files`), finds && (finds === 1 ? (files ? '1 search' : 'project') : `${finds} searches`)].filter(Boolean).join(', ')}`
}
/** hook_json_SessionStart is shown as "Hook Json SessionStart". */
const titled = (s: string) => s.replace(/[_-]+/g, ' ').trim().split(/\s+/).map(up).join(' ')
export function antigravityLine(t: ToolCall): string {
  const f = file(t), now = running(t)
  switch (t.kind) {
    case 'read': case 'search': return exploredLine([t])
    case 'edit': return `${now ? 'Editing' : 'Edited'} ${f || 'file'}`
    case 'delete': return `${now ? 'Deleting' : 'Deleted'} ${f || 'file'}`
    case 'move': return `${now ? 'Moving' : 'Moved'} ${f || 'file'}`
    case 'execute': return now ? 'Running command' : 'Ran command'
    case 'fetch': return now ? 'Opening page' : 'Opened page'
    default: return titled(t.title) || 'Used tool'
  }
}
/** ChatGPT and Codex: the command or file itself after one word. */
export function codexLine(t: ToolCall): [string, string] {
  const now = running(t), f = file(t)
  switch (t.kind) {
    case 'execute': return [now ? 'Running' : 'Ran', (t.input || t.title).split('\n')[0]]
    case 'read': return [now ? 'Reading' : 'Read', f]; case 'edit': return [now ? 'Editing' : 'Edited', f]; case 'delete': return ['Deleted', f]; case 'move': return ['Moved', f]
    case 'search': return [now ? 'Searching' : 'Searched', t.title]; case 'fetch': return [now ? 'Browsing' : 'Browsed', t.paths[0] ?? t.title]
    default: return [now ? 'Using' : 'Used', t.title]
  }
}
/** OpenCode: a sign and a word, as in its terminal. */
export function opencodeLine(t: ToolCall): [string, string] {
  const p = (t.diff?.path ?? t.paths[0] ?? '').replace(/\\/g, '/')
  switch (t.kind) {
    case 'read': return ['→', p || !running(t) ? `Read ${p}` : 'Reading file…']; case 'edit': return ['←', `${t.diff && !t.diff.oldText ? 'Write' : 'Edit'} ${p}`]; case 'delete': return ['×', `Delete ${p}`]; case 'move': return ['⇄', `Move ${p}`]
    case 'search': return ['✱', t.title || 'Searching content…']; case 'fetch': return ['%', `WebFetch ${t.paths[0] ?? t.title}`]; case 'execute': return ['$', t.input || t.title]; default: return ['⚙', t.title]
  }
}
/** The gist of a thought for one line: its heading, or its newest full sentence. */
export function gist(text: string): string {
  const heads = [...text.matchAll(/^\s*\*\*(.+?)\*\*\s*$/gm)]; if (heads.length) return heads[heads.length - 1][1]
  const t = text.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim(), l = t.match(/[^.!?]+[.!?]+(?=\s|$)/g)
  return (l?.[0] ?? t).trim().slice(0, 220)
}
/** "2m 19s", as Claude counts. */
export const count = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s` }
