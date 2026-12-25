// What the side panel shows, for both spaces. The tab lists themselves live in the store (openFiles, chatTabs).
import { create } from 'zustand'
import { useStore, type CodePanel, type Store } from '../lib/store'
import type { Space } from '../lib/types'
import * as T from '../code/tabs'
import { goWork, isWork } from '../shell/state'
import { isReduced } from '../shell/theme'
import { startRuns } from './running'

interface P {
  width: Record<Space, number>
  narrow: boolean                   // no room for both: the panel covers the conversation
  tucked: Record<Space, boolean>    // put away because the window became narrow; comes back with the room
  max: boolean; moving: boolean     // moving: being resized or sliding in
  beside: boolean                   // file list next to an open file
  search: number                    // counts requests to put the cursor in the project search
  dropping: boolean                 // a folder is held over the panel
}
interface Scope { tabs: string[]; active: string | null; open: boolean; width: number; at: number }
const KEY = 'vc.panel', WIDTH = { chat: 440, code: 480 }
const read = (): Record<string, Partial<Scope>> => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } }
const scopes = read(), widthOf = (k: string, s: Space) => { const w = Number(scopes[k]?.width); return w >= 300 && w <= 3000 ? w : WIDTH[s] }
const chatKey = 'chat', codeKey = (path?: string) => `code:${path ? T.norm(path) : ''}`
export const usePanel = create<P>(() => ({ width: { chat: widthOf(chatKey, 'chat'), code: WIDTH.code }, narrow: false, tucked: { chat: false, code: false }, max: false, moving: false, beside: true, search: 0, dropping: false }))
const st = () => useStore.getState()

export const frontOf = (s: Store) => (s.space === 'chat' ? s.chatTab : s.activeFile)
export const tabsOf = (s: Store) => (s.space === 'chat' ? s.chatTabs : s.openFiles)
export const isShown = (s: Store) => isWork(s.view) && s.panelOpen[s.space]
const setOpen = (open: boolean) => useStore.setState(s => ({ panelOpen: { ...s.panelOpen, [s.space]: open } }))
export function closePanel() {
  usePanel.setState(p => ({ tucked: { ...p.tucked, [st().space]: false }, max: false }))
  const inside = document.activeElement?.closest?.('.pn-panel'); setOpen(false)
  if (inside) requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>('.pn-main .ch-composer textarea')].find(e => e.getClientRects().length)?.focus({ preventScroll: true }))
}
export const togglePanel = () => { if (!isWork(st().view)) goWork(); if (st().panelOpen[st().space]) closePanel(); else setOpen(true) }
/** Closes a tab; with the last one gone the panel has nothing to show. */
export function shutTab(id: string) { st().closeFile(id); if (!tabsOf(st()).length) closePanel() }
/** Opens a tab from anywhere. Tabs that need the project switch to Code. */
export function showTab(id: string) {
  if (!T.inChat(id) && st().space !== 'code') st().setSpace('code')
  if (!isWork(st().view)) goWork()
  st().openFile(id)
}
/** For shortcuts: the tab in front closes the panel. */
export function toggleTab(id: string) {
  if (isShown(st()) && frontOf(st()) === id) return closePanel()
  showTab(id); if (id === T.FILES) usePanel.setState(p => ({ search: p.search + 1 }))
}
export function setWidth(n: number) { const s = st().space; usePanel.setState(p => ({ width: { ...p.width, [s]: n } })); note() }
/** Something on screen is sliding or being resized; the Eye, a native window above the page, stays out of sight until it stops. */
let still: ReturnType<typeof setTimeout> | undefined
export function moving(on: boolean) { clearTimeout(still); if (on) usePanel.setState({ moving: true }); else still = setTimeout(() => { usePanel.setState({ moving: false }); requestAnimationFrame(() => dispatchEvent(new Event('resize'))) }, isReduced() ? 0 : 240) }
export const setMax = (max: boolean) => { moving(true); usePanel.setState({ max }); moving(false) }
export function setNarrow(narrow: boolean) {
  if (narrow === usePanel.getState().narrow) return
  if (narrow) { const o = st().panelOpen; usePanel.setState({ narrow, tucked: o }); useStore.setState({ panelOpen: { chat: false, code: false } }) }
  else { const { tucked: t } = usePanel.getState(); usePanel.setState({ narrow, tucked: { chat: false, code: false } }); useStore.setState(s => ({ panelOpen: { chat: s.panelOpen.chat || t.chat, code: s.panelOpen.code || t.code } })) }
}

/* ---------- remembered per project, and for Chat ---------- */
let project = '', timer: ReturnType<typeof setTimeout> | undefined
const flush = () => { clearTimeout(timer); timer = undefined; try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(scopes).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, 40)))) } catch { /* storage full: only convenience data is lost */ } }
function note() {
  const s = st(), { width, tucked } = usePanel.getState(), at = Date.now()
  scopes[chatKey] = { ...T.keepTabs(s.chatTabs, s.chatTab, true), open: s.panelOpen.chat || tucked.chat, width: width.chat, at }
  if (project) scopes[project] = { ...T.keepTabs(s.openFiles, s.activeFile, false), open: s.panelOpen.code || tucked.code, width: width.code, at }
  timer ??= setTimeout(flush, 400)
}
function loadProject(path?: string) {
  project = path ? codeKey(path) : ''
  const old = project ? scopes[project] : undefined, { narrow } = usePanel.getState()
  const l = old ? T.keepTabs(old.tabs, old.active, false) : { tabs: path ? [T.FILES] : [], active: path ? T.FILES : null }, open = !!path && (old ? !!old.open && l.tabs.length > 0 : true)
  usePanel.setState(p => ({ width: { ...p.width, code: widthOf(project, 'code') }, tucked: { ...p.tucked, code: narrow && open } }))
  useStore.setState(s => ({ openFiles: l.tabs, activeFile: l.active, panelOpen: { ...s.panelOpen, code: open && !narrow } }))
}

/* ---------- codePanel, terminalOpen and activeArtifact follow the tab in front, and setting one opens its tab ---------- */
type Old = Pick<Store, 'codePanel' | 'terminalOpen' | 'activeArtifact'>
const PANEL: Partial<Record<T.Tab['kind'], CodePanel>> = { files: 'files', changes: 'changes', board: 'tasks' }, PANEL_TAB = { files: T.FILES, search: T.FILES, changes: T.CHANGES, tasks: T.BOARD }
export function fieldsOf(s: Pick<Store, 'space' | 'panelOpen' | 'chatTab' | 'activeFile'>): Old {
  const id = s.panelOpen[s.space] ? (s.space === 'chat' ? s.chatTab : s.activeFile) : null, t = id ? T.parseTab(id) : null
  return { codePanel: (t && PANEL[t.kind]) ?? null, terminalOpen: t?.kind === 'terminal', activeArtifact: t?.kind === 'artifact' ? t.id : null }
}
function follow(s: Store, p: Store) {
  if (s.project?.path !== p.project?.path) return loadProject(s.project?.path)
  if (s.openFiles !== p.openFiles || s.activeFile !== p.activeFile || s.chatTabs !== p.chatTabs || s.chatTab !== p.chatTab || s.panelOpen !== p.panelOpen) note()
  // Text sent to the message box must be seen, so a panel lying over the conversation makes room.
  if (s.composerDraft !== p.composerDraft && s.composerDraft && isWork(s.view)) uncover()
  if (isShown(s) && !isShown(p)) { moving(true); moving(false) }
  if (!isWork(s.view)) return
  if (isWork(p.view) && s.space === p.space) {
    const f = fieldsOf(s)
    if (s.codePanel !== p.codePanel && s.codePanel !== f.codePanel) {
      if (s.codePanel) { s.openFile(PANEL_TAB[s.codePanel]); if (s.codePanel === 'search') usePanel.setState(x => ({ search: x.search + 1 })) } else if (f.codePanel) closePanel()
    } else if (s.terminalOpen !== p.terminalOpen && s.terminalOpen !== f.terminalOpen) { if (s.terminalOpen) s.openFile(T.TERMINAL); else closePanel() }
    else if (s.activeArtifact !== p.activeArtifact && s.activeArtifact !== f.activeArtifact) { if (s.activeArtifact) s.openFile(T.artifactTab(s.activeArtifact)); else if (f.activeArtifact) shutTab(T.artifactTab(f.activeArtifact)) }
  }
  const n = st(), f = fieldsOf(n)
  if (n.codePanel !== f.codePanel || n.terminalOpen !== f.terminalOpen || n.activeArtifact !== f.activeArtifact) useStore.setState(f)
}
export function uncover() { const { narrow, max } = usePanel.getState(); if (max) usePanel.setState({ max: false }); if (narrow && st().panelOpen[st().space]) closePanel() }

let started = false
/** Called once, before the app's data is loaded. */
export function startPanel() {
  if (started) return
  started = true
  const c = scopes[chatKey]
  if (c) { const l = T.keepTabs(c.tabs, c.active, true); useStore.setState(s => ({ chatTabs: l.tabs, chatTab: l.active, panelOpen: { ...s.panelOpen, chat: !!c.open && l.tabs.length > 0 } })) }
  useStore.subscribe((s, p) => { follow(s, p); if (s.ready && !p.ready) startRuns() })
  addEventListener('vc:review', e => { const id = (e as CustomEvent<{ checkpointId?: string }>).detail?.checkpointId; if (id) showTab(T.reviewTab(id)) })
  addEventListener('vc-code-talk', uncover)
  addEventListener('pagehide', () => { if (timer) flush() })
}
