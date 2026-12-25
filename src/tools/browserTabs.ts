import { create } from 'zustand'
import { api, events, type Rect } from '../lib/api'
import type { BrowserState } from '../lib/types'

/** Tabs live outside the view: leaving the browser only hides the pages, so they are as you left them when you come back. */
export interface Tab { key: number; id: string | null; url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean; error: string }
export interface Seen { url: string; title: string; at: number }
const KEY = 'vc.browser.recent'
const read = (): Seen[] => { try { const l = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(l) ? l.filter(x => typeof x?.url === 'string') : [] } catch { return [] } }
let next = 1
export const blankTab = (): Tab => ({ key: next++, id: null, url: '', title: '', loading: false, canBack: false, canForward: false, error: '' })
interface B { tabs: Tab[]; active: number; recent: Seen[] }
const start = blankTab()
export const useTabs = create<B>(() => ({ tabs: [start], active: start.key, recent: read() }))
const patch = (key: number, p: Partial<Tab>) => useTabs.setState(s => ({ tabs: s.tabs.map(t => (t.key === key ? { ...t, ...p } : t)) }))
const save = (recent: Seen[]) => { useTabs.setState({ recent }); try { localStorage.setItem(KEY, JSON.stringify(recent)) } catch { /* the list is a convenience */ } }
export const forget = (url?: string) => save(url ? useTabs.getState().recent.filter(r => r.url !== url) : [])
/** States can arrive before browser_open returns the id they belong to. */
const early = new Map<string, BrowserState>()
let wired = false
export function wire() {
  if (wired) return; wired = true
  void events.browser(e => {
    const t = useTabs.getState().tabs.find(x => x.id === e.id)
    if (!t) { early.set(e.id, e); if (early.size > 20) early.delete(early.keys().next().value!); return }
    apply(t.key, e)
  })
}
function apply(key: number, e: BrowserState) {
  patch(key, { url: e.url, title: e.title, loading: e.loading, canBack: e.canBack, canForward: e.canForward })
  if (!e.loading && /^https?:/.test(e.url)) save([{ url: e.url, title: e.title, at: Date.now() }, ...useTabs.getState().recent.filter(r => r.url !== e.url)].slice(0, 40))
}
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))
export async function go(key: number, url: string, rect: Rect) {
  const t = useTabs.getState().tabs.find(x => x.key === key); if (!t) return
  patch(key, { url, loading: true, error: '' })
  try {
    if (t.id) return await api.browserNavigate(t.id, url)
    const id = await api.browserOpen(url, rect)
    if (!useTabs.getState().tabs.some(x => x.key === key)) return void api.browserClose(id).catch(() => {})   // closed while it was opening
    patch(key, { id }); const e = early.get(id); early.delete(id); if (e) apply(key, e)
  } catch (e) { patch(key, { loading: false, error: text(e) }) }
}
export const act = (t: Tab, a: 'back' | 'forward' | 'reload' | 'stop') => { if (t.id) void api.browserAction(t.id, a).catch(e => patch(t.key, { error: text(e) })) }
export function addTab() { const t = blankTab(); useTabs.setState(s => ({ tabs: [...s.tabs, t], active: t.key })); return t.key }
export function closeTab(key: number) {
  const { tabs, active } = useTabs.getState(), i = tabs.findIndex(t => t.key === key); if (i < 0) return
  if (tabs[i].id) void api.browserClose(tabs[i].id!).catch(() => {})
  let rest = tabs.filter(t => t.key !== key); if (!rest.length) rest = [blankTab()]
  useTabs.setState({ tabs: rest, active: active === key ? rest[Math.min(i, rest.length - 1)].key : active })
}
