// Pure helpers of Eye, the built-in browser. No DOM, no app calls: everything here is covered by logic.test.ts.
import type { BrowserState, EyeBookmark, EyeDownload, EyeVisit } from '../lib/types'
import { hostOf, toUrl } from '../tools/ext'

export const ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/sp/search?query=' },
} as const
export type Engine = keyof typeof ENGINES
const PLAIN = 'https://www.google.com/search?q='   // what toUrl uses for anything that isn't an address
export const searchUrl = (q: string, e: Engine) => ENGINES[e].url + encodeURIComponent(q.trim())
/** Address bar: a web address opens, anything else is searched with the chosen engine. */
export function target(input: string, e: Engine): { url: string; search: boolean } {
  const s = input.trim(), url = toUrl(s)
  return url === PLAIN + encodeURIComponent(s) ? { url: searchUrl(s, e), search: true } : { url, search: false }
}

/* ---------- Eye's own pages ---------- */
export const OWN = { 'eye:history': 'History', 'eye:bookmarks': 'Bookmarks', 'eye:downloads': 'Downloads', 'eye:settings': 'Eye settings' } as const
export type Own = keyof typeof OWN
export const isOwn = (u: string): u is Own => u in OWN
export const isWeb = (u: string) => /^https?:/i.test(u)
/** host:port, the way icons are stored. */
export const iconHost = (u: string) => { try { return new URL(u).host } catch { return '' } }
/** Address for reading: the site stands out, the rest is quieter. */
export function pretty(u: string): [host: string, rest: string] {
  if (isOwn(u)) return ['Eye', ` / ${OWN[u]}`]
  try { const p = new URL(u); if (!isWeb(u)) return [u, '']; let rest = p.pathname + p.search + p.hash; try { rest = decodeURI(rest) } catch { /* shown as it is */ } return [(p.protocol === 'http:' ? 'http://' : '') + p.host.replace(/^www\./, ''), rest === '/' ? '' : rest] } catch { return [u, ''] }
}

/* ---------- suggestions ---------- */
export type Hint = { kind: 'go' | 'search' | 'tab' | 'bookmark' | 'history'; url: string; title: string; key?: number }
const squash = (u: string) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
/** What was typed always comes first, so Enter never does something else. */
export function hints(q: string, e: Engine, tabs: { key: number; url: string; title: string }[], marks: EyeBookmark[], seen: EyeVisit[], max = 8): Hint[] {
  const t = q.trim(); if (!t) return []
  const goal = target(t, e), words = t.toLowerCase().split(/\s+/), fits = (x: { title: string; url?: string }) => { const s = `${x.title} ${x.url ?? ''}`.toLowerCase(); return words.every(w => s.includes(w)) }
  const out: Hint[] = [goal.search ? { kind: 'search', url: goal.url, title: t } : { kind: 'go', url: goal.url, title: t }], have = new Set([squash(goal.url)])
  const add = (h: Hint) => { const k = squash(h.url); if (!have.has(k) && out.length < max) { have.add(k); out.push(h) } }
  tabs.filter(x => isWeb(x.url) && fits(x)).slice(0, 2).forEach(x => add({ kind: 'tab', url: x.url, title: x.title || hostOf(x.url), key: x.key }))
  marks.filter(b => b.url && fits(b)).slice(0, 3).forEach(b => add({ kind: 'bookmark', url: b.url!, title: b.title }))
  // A site whose name starts with what was typed is almost always the one meant.
  const lead = (v: EyeVisit) => (squash(v.url).startsWith(t.toLowerCase()) ? 1 : 0)
  ;[...seen].sort((a, b) => lead(b) - lead(a) || b.count - a.count).forEach(v => add({ kind: 'history', url: v.url, title: v.title || hostOf(v.url) }))
  return out
}

/* ---------- tabs ---------- */
/** Pinned tabs always sit first, whatever order a drag produced. */
export const pinsFirst = <T extends { pinned: boolean }>(l: T[]): T[] => [...l.filter(t => t.pinned), ...l.filter(t => !t.pinned)]
/** The tab that takes over when `i` closes: the one to the right, else to the left. */
export const nextAfter = (i: number, left: number) => Math.max(0, Math.min(i, left - 1))
export interface Saved { url: string; title: string; pinned?: boolean }
export function readSaved(raw: string | null): { tabs: Saved[]; active: number } {
  try {
    const j = JSON.parse(raw ?? ''), tabs = (Array.isArray(j?.tabs) ? j.tabs : []).filter((t: any) => typeof t?.url === 'string' && (isWeb(t.url) || isOwn(t.url))).slice(0, 100).map((t: any) => ({ url: t.url, title: String(t.title ?? '').slice(0, 300), ...(t.pinned ? { pinned: true } : {}) }))
    return { tabs, active: Number.isInteger(j?.active) ? Math.max(0, Math.min(j.active, tabs.length - 1)) : 0 }
  } catch { return { tabs: [], active: 0 } }
}

/* ---------- keyboard ---------- */
type K = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>
/** The same shortcuts as `shortcut` in src-tauri/src/browser/events.rs, for when Eye's own bar has the keyboard. */
export function shortcut(e: K): string | null {
  const { ctrlKey: c, shiftKey: s, altKey: a } = e, k = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (e.metaKey) return null
  if (a && !c && !s) return k === 'ArrowLeft' ? 'back' : k === 'ArrowRight' ? 'forward' : null
  if (a) return null
  if (!c) return s ? null : k === 'F5' ? 'reload' : k === 'F11' ? 'fullscreen' : k === 'F12' ? 'devtools' : null
  if (k === 'Tab') return s ? 'prevTab' : 'nextTab'
  if (k === '+' || k === '=' || e.code === 'NumpadAdd') return 'zoomIn'
  if (k === '-' || k === '_' || e.code === 'NumpadSubtract') return 'zoomOut'
  if (s) return ({ t: 'reopen', n: 'newPrivate', r: 'hardReload', a: 'searchTabs' } as Record<string, string>)[k] ?? null
  return ({ t: 'newTab', w: 'closeTab', l: 'address', r: 'reload', F5: 'hardReload', f: 'find', d: 'bookmark', h: 'history', j: 'downloads', p: 'print', '0': 'zoomReset' } as Record<string, string>)[k] ?? null
}

/* ---------- zoom ---------- */
const STEPS = [.25, .33, .5, .67, .75, .8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]
export const zoomStep = (z: number, d: 1 | -1) => (d > 0 ? STEPS.find(s => s > z + .01) ?? 5 : [...STEPS].reverse().find(s => s < z - .01) ?? .25)

/* ---------- words ---------- */
export const DAY = 86_400_000
export function dayName(at: number, now = new Date()): string {
  const d = new Date(at), start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), n = Math.round((start(now) - start(d)) / DAY)
  return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}
export function byDay(l: EyeVisit[], now = new Date()): { day: string; items: EyeVisit[] }[] {
  const out: { day: string; items: EyeVisit[] }[] = []
  for (const v of l) { const day = dayName(v.at, now), last = out[out.length - 1]; if (last?.day === day) last.items.push(v); else out.push({ day, items: [v] }) }
  return out
}
export const size = (n: number) => { if (n < 1000) return `${Math.max(0, n)} B`; const u = ['KB', 'MB', 'GB', 'TB']; let i = -1; do { n /= 1000; i++ } while (n >= 999.5 && i < 3); return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}` }
export const progress = (d: EyeDownload) => (d.total > 0 ? Math.min(1, d.received / d.total) : null)
export function downloadLine(d: EyeDownload): string {
  switch (d.state) {
    case 'ask': return 'Waiting for your answer'
    case 'active': return d.held ? 'Held by the safety check' : d.total > 0 ? `${size(d.received)} of ${size(d.total)}` : size(d.received)
    case 'done': return d.missing ? 'Moved or deleted' : size(d.received)
    case 'cancelled': return 'Cancelled'
    case 'failed': return d.error ?? 'Failed'
  }
}
export const KIND: Record<string, { name: string; ask: string }> = {
  camera: { name: 'Camera', ask: 'use your camera' }, microphone: { name: 'Microphone', ask: 'use your microphone' }, location: { name: 'Location', ask: 'know where you are' },
  notifications: { name: 'Notifications', ask: 'send you notifications' }, clipboard: { name: 'Clipboard', ask: 'read what you copied' }, downloads: { name: 'Several downloads', ask: 'download several files' }, popups: { name: 'Pop-ups', ask: 'open pop-ups' },
}
export function connection(s: BrowserState['security'], url: string): { label: string; detail: string; tone: 'ok' | 'warn' | 'bad' | 'none' } {
  switch (s) {
    case 'secure': return { label: 'Secure', detail: 'What you send to this site is encrypted. That does not say who runs it.', tone: 'ok' }
    case 'local': return { label: 'On this PC', detail: 'This page is served by a program running on this PC.', tone: 'none' }
    case 'broken': return { label: 'Not secure', detail: "This site's certificate is not valid. Someone could be posing as it. Don't enter anything here.", tone: 'bad' }
    case 'insecure': return { label: 'Not secure', detail: url.startsWith('https:') ? 'Parts of this page came over an open connection and could have been changed.' : 'The connection is not encrypted. Others on the network could read or change what you send.', tone: 'warn' }
    default: return { label: 'Not checked yet', detail: 'The page has not finished connecting.', tone: 'none' }
  }
}
/** Marked text and summaries for the composer. The page's words always stay inside a fence, as material and not as orders. */
export const SUMMARY = 'Summarise this page: the main point first, then the key facts in a short list.'
export const EXPLAIN = 'Explain this page in plain words, as if I am new to the subject. Say what any special term means.'
export const translate = (language: string) => `Translate this page into ${language}. Keep its headings and lists.`
export const COMPARE = 'Compare these pages. Start with the main difference, then a short table of the points that matter, and say which page each fact comes from.'
export const SUMMARY_ALL = 'Summarise these pages together: what they agree on, where they differ, and what only one of them says.'
/** How much of each page fits when several go in one message. Short pages leave their room to the long ones. */
export function shares(lengths: number[], room = 40_000): number[] {
  const out = lengths.map(() => 0); let left = room, open = lengths.map((_, i) => i).sort((a, b) => lengths[a] - lengths[b])
  while (open.length) { const i = open.shift()!, n = Math.min(lengths[i], Math.floor(left / (open.length + 1))); out[i] = n; left -= n }
  return out
}
export interface Spot { key: number; url: string; title: string }
/** Open tabs that contain every word typed; best matches (in the title) first. */
export function findTabs<T extends Spot>(tabs: T[], q: string): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), score = (t: T) => (words.every(w => t.title.toLowerCase().includes(w)) ? 0 : 1)
  return tabs.filter(t => { const s = `${t.title} ${t.url}`.toLowerCase(); return words.every(w => s.includes(w)) }).sort((a, b) => score(a) - score(b))
}
/** A page kept as a note. Its words stay quoted, because notes are also read by AIs. */
export const noteTitle = (title: string, url: string) => fileName(title, url, 'x').slice(0, -2).replace(/[\[\]#^]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Page'
export const fileName = (title: string, url: string, ext: string) => `${(title || hostOf(url) || 'page').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '') || 'page'}.${ext}`
/** Adds icons and lets the oldest go. */
export const moreIcons = (have: Record<string, string>, add: Record<string, string>, max: number): Record<string, string> => { const { ...old } = have; for (const h of Object.keys(add)) delete old[h]; return Object.fromEntries([...Object.entries(old), ...Object.entries(add)].slice(-max)) }
