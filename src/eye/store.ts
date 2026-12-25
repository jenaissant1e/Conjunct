// Eye's tabs and everything the pages report. It lives outside the screen, so leaving Eye only hides the pages.
import { create } from 'zustand'
import { api, events, type Rect } from '../lib/api'
import { SITE_ICONS } from '../lib/limits'
import { useStore } from '../lib/store'
import type { BrowserState, EyeAsk, EyeBookmark, EyeDownload, EyeEvent } from '../lib/types'
import { confirm } from '../ui'
import { ENGINES, iconHost, isOwn, isWeb, moreIcons, nextAfter, pinsFirst, readSaved, type Engine, type Own } from './logic'

export type Device = 'off' | 'phone' | 'tablet'
/** `id` is the live page; a tab without one has not been opened since the app started (or shows one of Eye's own pages). */
export interface Tab {
  key: number; id: string | null; url: string; title: string; error: string; pinned: boolean; private: boolean; device: Device; opening: boolean
  icon?: string; loading: boolean; canBack: boolean; canForward: boolean; audio: boolean; muted: boolean; asleep: boolean; fullscreen: boolean; zoom: number; security: BrowserState['security']; crashed?: BrowserState['crashed']; ai?: string
}
export interface Popup { n: number; tab: string; url: string; origin: string }
export interface Find { key: number; query: string; index: number; count: number }
export interface Prefs { engine: Engine; bar: boolean; restore: boolean; dark: boolean }
interface E {
  tabs: Tab[]; active: number; closed: { url: string; title: string; pinned: boolean; at: number }[]
  asks: EyeAsk[]; popups: Popup[]; notices: { n: number; tab: string; text: string }[]; downloads: EyeDownload[]; find: Find | null; full: boolean; searching: boolean
  bookmarks: EyeBookmark[]; icons: Record<string, string>; prefs: Prefs
  focus: { what: 'address' | 'find'; n: number } | null
}
const TABS = 'eye.tabs', PREFS = 'eye.prefs', LIVE = 'eye.live'
const get = (s: Storage, k: string) => { try { return s.getItem(k) } catch { return null } }
const put = (s: Storage, k: string, v: unknown) => { try { s.setItem(k, JSON.stringify(v)) } catch { /* only convenience is lost */ } }
let next = 1, n = 1
export const blank = (p: Partial<Tab> = {}): Tab => ({ key: next++, id: null, url: '', title: '', error: '', pinned: false, private: false, device: 'off', opening: false, loading: false, canBack: false, canForward: false, audio: false, muted: false, asleep: false, fullscreen: false, zoom: 1, security: 'none', ...p })
const readPrefs = (): Prefs => { let p: Partial<Prefs> = {}; try { p = JSON.parse(get(localStorage, PREFS) ?? '{}') } catch { /* defaults */ } return { engine: p.engine && p.engine in ENGINES ? p.engine : 'google', bar: p.bar ?? true, restore: p.restore ?? true, dark: p.dark ?? false } }
function first(): { tabs: Tab[]; active: number } {
  const prefs = readPrefs(), s = readSaved(get(localStorage, TABS)), keep = s.tabs.filter(t => prefs.restore || t.pinned), on = s.tabs[s.active]
  const tabs = keep.map(t => blank(t)); if (!tabs.length) tabs.push(blank())
  return { tabs, active: tabs[Math.max(0, keep.indexOf(on))].key }
}
export const useEye = create<E>(() => ({ ...first(), closed: [], asks: [], popups: [], notices: [], downloads: [], find: null, full: false, searching: false, bookmarks: [], icons: {}, prefs: readPrefs(), focus: null }))
const st = useEye.getState, set = useEye.setState
export const tabOf = (key: number) => st().tabs.find(t => t.key === key)
export const current = () => { const s = st(); return s.tabs.find(t => t.key === s.active) ?? s.tabs[0] }
export const patch = (key: number, p: Partial<Tab>) => set(s => ({ tabs: s.tabs.map(t => (t.key === key ? { ...t, ...p } : t)) }))
export const setPrefs = (p: Partial<Prefs>) => { set(s => ({ prefs: { ...s.prefs, ...p } })); put(localStorage, PREFS, st().prefs) }
export const focusOn = (what: 'address' | 'find') => set({ focus: { what, n: n++ } })
const guard = <R,>(f: () => Promise<R>) => useStore.getState().guard(f)
/** Dark websites: told to each page once, when it appears or when the switch moves. */
const dark = (id: string) => { if (st().prefs.dark) void api.browserDark(id, true).catch(() => {}) }
export const setDark = (on: boolean) => { setPrefs({ dark: on }); void guard(() => Promise.all(st().tabs.filter(t => t.id).map(t => api.browserDark(t.id!, on)))) }
const words = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Private tabs are never written down.
let timer = 0
useEye.subscribe((s, old) => {
  if (s.tabs === old.tabs && s.active === old.active) return
  clearTimeout(timer); timer = window.setTimeout(save, 400)
})
export function save() {
  const s = st(), keep = s.tabs.filter(t => !t.private && t.url)
  put(localStorage, TABS, { tabs: keep.map(t => ({ url: t.url, title: t.title, ...(t.pinned ? { pinned: true } : {}) })), active: Math.max(0, keep.findIndex(t => t.key === s.active)) })
  put(sessionStorage, LIVE, keep.map(t => t.id))
}
addEventListener('pagehide', save)

/* ---------- what the pages report ---------- */
/** States can arrive before browser_open returns the id they belong to. */
const early = new Map<string, BrowserState>(), opening = new Set<number>()
const fields = (e: BrowserState): Partial<Tab> => ({ title: e.title, icon: e.icon, loading: e.loading, canBack: e.canBack, canForward: e.canForward, audio: e.audio, muted: e.muted, private: e.private, asleep: e.asleep, fullscreen: e.fullscreen, zoom: e.zoom, security: e.security, crashed: e.crashed, ai: e.ai })
function apply(key: number, e: BrowserState) {
  const was = tabOf(key)?.ai
  patch(key, { ...fields(e), ...(e.url && e.url !== 'about:blank' ? { url: e.url } : {}) })
  const h = iconHost(e.url); if (e.icon && h && !e.private && st().icons[h] !== e.icon) keepIcons({ [h]: e.icon })
  if (!!was !== !!e.ai && screen.id !== e.id) { const t = tabOf(key); if (t) away(t) }
}
/** Which page is on screen now. Kept by EyeView. */
export const screen = { id: null as string | null, size: { width: 1280, height: 800 }, owner: null as symbol | null }   // owner: Eye can be a full view or a side panel tab; while one replaces the other, only the newer places pages
let seq = 0
export const place = (id: string, r: Rect, visible: boolean) => api.browserBounds(id, r, visible, (seq = Math.max(performance.timeOrigin + performance.now(), seq + .001)))
/** Out of sight. A page an AI is using is moved aside instead of hidden: hidden pages stop drawing, and the AI would see nothing. */
export function away(t: Pick<Tab, 'id' | 'ai'>) { if (t.id) void place(t.id, { x: -20_000, y: 0, ...screen.size }, !!t.ai).catch(() => {}) }
function adopt(e: BrowserState, opener?: string, active = false) {
  if (st().tabs.some(t => t.id === e.id)) return
  const t = blank({ id: e.id, url: e.url === 'about:blank' ? '' : e.url, ...fields(early.get(e.id) ?? e) }), from = st().tabs.findIndex(x => x.id === opener); early.delete(e.id)
  if (!t.url) t.url = 'about:blank'
  dark(e.id)
  set(s => { const l = [...s.tabs]; if (from < 0) l.push(t); else { let i = from + 1; while (l[i]?.pinned) i++; l.splice(i, 0, t) } return { tabs: l, ...(active ? { active: t.key } : {}) } })
  if (!active) away(t)
}
function hear(e: EyeEvent) {
  const byId = (id: string) => st().tabs.find(t => t.id === id)
  switch (e.type) {
    case 'opened': return adopt(e.tab, e.opener, e.active)
    case 'closed': { const t = byId(e.id); if (t) drop(t.key); return }
    case 'activate': { const t = byId(e.id); if (t) set({ active: t.key }); return }
    case 'want': return void openNew(e.url, { private: e.private, background: e.background, after: e.opener })
    case 'popup': return set(s => ({ popups: [...s.popups.filter(p => p.tab !== e.id || p.url !== e.url), { n: n++, tab: e.id, url: e.url, origin: e.origin }].slice(-20) }))
    case 'notice': { const k = n++; set(s => ({ notices: [...s.notices.filter(x => x.tab !== e.id), { n: k, tab: e.id, text: e.text }] })); setTimeout(() => set(s => ({ notices: s.notices.filter(x => x.n !== k) })), 9000); return }
    case 'key': return void onKey?.(e.key, true)
    case 'find': { const t = byId(e.id); return set(s => (s.find && t?.key === s.find.key ? { find: { ...s.find, index: e.index, count: e.count } } : {})) }
    case 'selection': { const t = byId(e.id); if (t) onSelection?.(t); return }
    case 'ask': return set(s => ({ asks: [...s.asks.filter(a => a.id !== e.ask.id), e.ask] }))
    case 'askClosed': return set(s => ({ asks: s.asks.filter(a => a.id !== e.id) }))
    case 'download': {
      set(s => ({ downloads: s.downloads.some(d => d.id === e.download.id) ? s.downloads.map(d => (d.id === e.download.id ? e.download : d)) : [e.download, ...s.downloads] }))
      // A link that only leads to a file leaves an empty tab behind.
      const t = byId(e.download.tab); if (t && t.url === e.download.url && !t.title && !t.canBack && e.download.state !== 'ask' && e.download.state !== 'active' && st().tabs.length > 1) closeTab(t.key)
    }
  }
}
let onKey: ((k: string, fromPage: boolean) => void) | null = null, onSelection: ((t: Tab) => void) | null = null
/** The screen lends its hands for things only it can do. */
export const attach = (k: typeof onKey, s: typeof onSelection) => { onKey = k; onSelection = s }

let wired: Promise<void> | null = null
export function wire() {
  return (wired ??= (async () => {
    const old = (() => { try { return JSON.parse(get(sessionStorage, LIVE) ?? '[]') as (string | null)[] } catch { return [] } })()
    await Promise.all([events.browser(e => { const t = st().tabs.find(x => x.id === e.id); if (t) apply(t.key, e); else { early.set(e.id, e); if (early.size > 40) early.delete(early.keys().next().value!) } }), events.eye(hear)])
    const [now, bookmarks] = await Promise.all([api.browserState(), api.browserBookmarks()])
    set({ asks: now.asks, downloads: now.downloads, bookmarks })
    // The window itself was reloaded: pages that kept running go back to their tabs. Others were opened by an AI.
    const cold = st().tabs.filter(t => !t.id)
    for (const live of now.tabs) { const t = cold[old.indexOf(live.id)]; if (t && !t.id && t.url === live.url) { patch(t.key, { id: live.id }); apply(t.key, live); dark(live.id) } else adopt(live) }
    void loadIcons([...st().tabs.map(t => t.url), ...bookmarks.map(b => b.url ?? '')])
  })().catch(e => { wired = null; useStore.getState().toast(words(e), 'error') }))
}
const asked = new Set<string>()
function keepIcons(add: Record<string, string>) { set(s => ({ icons: moreIcons(s.icons, add, SITE_ICONS) })); if (asked.size > SITE_ICONS) asked.clear() }
export async function loadIcons(urls: string[]) {
  const want = [...new Set(urls.map(iconHost))].filter(h => h && !st().icons[h] && !asked.has(h)); if (!want.length) return
  want.forEach(h => asked.add(h))
  try { const got = await api.browserIcons(want); if (Object.keys(got).length) keepIcons(Object.fromEntries(Object.entries(got).filter(([h]) => !st().icons[h]))) } catch { /* the globe stands in */ }
}

/* ---------- doing things ---------- */
/** Loads an address in a tab. Eye's own pages need no web view. */
export async function go(key: number, url: string, rect: Rect) {
  const t = tabOf(key); if (!t) return
  if (isOwn(url)) { if (t.id) void api.browserClose(t.id).catch(() => {}); return set(s => ({ tabs: s.tabs.map(x => (x.key === key ? blank({ key, url, pinned: x.pinned }) : x)) })) }
  if (opening.has(key)) { later.set(key, url); return patch(key, { url }) }
  opening.add(key); patch(key, { url, loading: true, opening: true, error: '', ...(t.url !== url ? { title: '', icon: undefined } : {}) })
  try {
    await wire()
    let id = tabOf(key)?.id ?? null
    if (id && t.crashed === 'browser') { await api.browserClose(id).catch(() => {}); patch(key, { id: null, crashed: undefined }); id = null }
    if (id) { patch(key, { crashed: undefined }); await api.browserNavigate(id, url) } else {
      id = await api.browserOpen(url, rect, { private: t.private })
      if (!tabOf(key)) return void api.browserClose(id).catch(() => {})   // closed while it was opening
      patch(key, { id }); const e = early.get(id); early.delete(id); if (e) apply(key, e)
      dark(id); if (t.muted) void api.browserAction(id, 'mute').catch(() => {})
    }
  } catch (e) { patch(key, { loading: false, error: words(e) }) } finally { opening.delete(key); patch(key, { opening: false }) }
  const then = later.get(key); later.delete(key); if (then && then !== url) await go(key, then, rect)
}
/** Another address typed while the page was still being made. */
const later = new Map<number, string>()
export const act = (t: Tab, a: Parameters<typeof api.browserAction>[1]) => { if (t.id) void guard(() => api.browserAction(t.id!, a)) }
export function reload(t: Tab, rect: Rect, hard = false) {
  if (t.crashed === 'browser' || !t.id) { if (isWeb(t.url)) void go(t.key, t.url, rect) } else { if (t.crashed) patch(t.key, { crashed: undefined }); act(t, hard ? 'hardReload' : 'reload') }
}
export function addTab(p: Partial<Tab> = {}, o: { background?: boolean; after?: string | null } = {}) {
  const t = blank(p)
  set(s => { const l = [...s.tabs], i = o.after ? l.findIndex(x => x.id === o.after) : -1; l.splice(i < 0 ? l.length : i + 1, 0, t); return { tabs: pinsFirst(l), ...(o.background ? {} : { active: t.key }) } })
  return t.key
}
/** A tab with an address. It loads when it is shown, or straight away behind the current one. */
export async function openNew(url: string, o: { private?: boolean; background?: boolean; after?: string | null } = {}) {
  const key = addTab({ url, private: !!o.private }, o); if (!o.background) return
  patch(key, { loading: true, opening: true })
  try {
    const id = await api.browserOpen(url, { x: 0, y: 0, width: 1280, height: 800 }, { private: !!o.private, background: true })
    if (!tabOf(key)) return void api.browserClose(id).catch(() => {})
    patch(key, { id }); const e = early.get(id); early.delete(id); if (e) apply(key, e)
    dark(id); if (screen.id !== id) away({ id })
  } catch (e) { patch(key, { loading: false, error: words(e) }) } finally { patch(key, { opening: false }) }
}
/** Opens one of Eye's own pages: the tab that has it, else an empty tab, else a new one. */
export function openOwn(url: Own) {
  const s = st(), have = s.tabs.find(t => t.url === url), cur = current()
  if (have) set({ active: have.key }); else if (!cur.url && !cur.private) patch(cur.key, { url }); else addTab({ url })
}
/** Takes a tab out of the strip; the page behind it is gone already or is closed by the caller. */
function drop(key: number) {
  const { tabs, active, find } = st(), i = tabs.findIndex(t => t.key === key); if (i < 0) return
  const t = tabs[i]; let rest = tabs.filter(x => x.key !== key); if (!rest.length) rest = [blank()]
  set(s => ({ tabs: rest, active: active === key ? rest[nextAfter(i, rest.length)].key : active, find: find?.key === key ? null : find, popups: s.popups.filter(p => p.tab !== t.id), notices: s.notices.filter(p => p.tab !== t.id), asks: s.asks.filter(a => a.tab !== t.id),
    closed: t.private || !t.url || t.url === 'about:blank' ? s.closed : [...s.closed, { url: t.url, title: t.title, pinned: t.pinned, at: i }].slice(-25) }))
}
export async function closeTab(key: number) {
  const t = tabOf(key); if (!t) return
  const files = st().downloads.filter(d => d.tab === t.id && (d.state === 'active' || d.state === 'ask'))
  if (files.length && !(await confirm({ title: files.length === 1 ? 'Stop the download?' : `Stop ${files.length} downloads?`, body: `Closing this tab cancels ${files.length === 1 ? files[0].name : 'its downloads'}.`, action: 'Close tab', danger: true }))) return
  for (const d of files) await api.browserDownload(d.id, d.state === 'ask' ? 'discard' : 'cancel').catch(() => {})
  if (t.id) void api.browserClose(t.id).catch(() => {})
  drop(key)
}
export function reopen() {
  const s = st(), t = s.closed[s.closed.length - 1]; if (!t) return
  const b = blank({ url: t.url, title: t.title, pinned: t.pinned })
  set(x => { const l = [...x.tabs]; l.splice(Math.min(t.at, l.length), 0, b); return { closed: x.closed.slice(0, -1), tabs: pinsFirst(l), active: b.key } })
}
/** Brings back one particular closed tab, at the end of the strip. */
export function reopenAt(i: number) {
  const t = st().closed[i]; if (!t) return
  set(s => ({ closed: s.closed.filter((_, x) => x !== i) })); addTab({ url: t.url, title: t.title, pinned: t.pinned })
}
export const duplicate = (t: Tab) => { const i = st().tabs.indexOf(t), b = blank({ url: t.url, title: t.title, private: t.private }); set(s => { const l = [...s.tabs]; l.splice(i + 1, 0, b); return { tabs: pinsFirst(l), active: b.key } }) }
export const pin = (t: Tab) => set(s => ({ tabs: pinsFirst(s.tabs.map(x => (x.key === t.key ? { ...x, pinned: !x.pinned } : x))) }))
export const mute = (t: Tab) => { if (t.id) act(t, t.muted ? 'unmute' : 'mute'); else patch(t.key, { muted: !t.muted }) }
export const step = (d: 1 | -1) => set(s => ({ active: s.tabs[(s.tabs.findIndex(t => t.key === s.active) + d + s.tabs.length) % s.tabs.length].key }))

export const refreshBookmarks = async () => { const b = await guard(api.browserBookmarks); if (b) { set({ bookmarks: b }); void loadIcons(b.map(x => x.url ?? '')) } }
export const answer = (a: EyeAsk, r: Parameters<typeof api.browserAnswer>[1]) => { set(s => ({ asks: s.asks.filter(x => x.id !== a.id) })); void guard(() => api.browserAnswer(a.id, r)) }
export const download = async (d: EyeDownload, a: Parameters<typeof api.browserDownload>[1]) => { await guard(() => api.browserDownload(d.id, a)); if (a === 'remove') set(s => ({ downloads: s.downloads.filter(x => x.id !== d.id) })) }
export const refreshDownloads = async () => { const r = await guard(api.browserState); if (r) set({ downloads: r.downloads }) }
