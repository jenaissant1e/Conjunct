import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Code2, CornerDownLeft, Eye, File, FileDiff, Folder, ListTodo, MessageCircle, MessagesSquare, PanelLeft, PanelRight, Plus, RefreshCw, Search, Settings2, SquareTerminal, SunMoon, TextQuote, Workflow } from 'lucide-react'
import { api } from '../lib/api'
import { Lru } from '../lib/lru'
import { useStore } from '../lib/store'
import { cx, Kbd, Logo, Spinner } from '../ui'
import { useLayer } from '../ui/layers'
import * as T from '../code/tabs'
import { showTab, togglePanel, usePanel } from '../panel/state'
import { marks, score, top } from './fuzzy'
import { NAV } from './Sidebar'
import { actions } from './shortcuts'
import { change, INDEX, TAB_NAME } from './settings/common'
import { appearanceOf, themeOf } from './theme'
import { ago, goWork, isWork, openSettings, useShell, workRoot, type SettingsTab } from './state'

interface Item { id: string; label: string; sub?: string; low: string; icon: ReactNode; hint?: string; keys?: string; run: () => void }
interface Shown { item: Item; group: string; hl: number[] }
const st = () => useStore.getState()
const it = (id: string, label: string, icon: ReactNode, run: () => void, x: Partial<Item> = {}): Item => ({ id, label, low: label.toLowerCase(), icon, run, ...x })
const TABS = Object.entries(TAB_NAME) as [SettingsTab, string][]
const nextTheme = () => { const s = st().settings, a = appearanceOf(s), l = ['midnight', 'graphite', 'daylight'] as const, c = themeOf(s?.theme ?? 'midnight', a.followSystem); void change({ theme: l[(l.indexOf(c) + 1) % 3], appearance: { ...a, followSystem: false } }) }

function commands(): Item[] {
  const I = 16
  return [
    it('a:new', 'New session', <Plus size={I} />, actions.newSession, { keys: 'Ctrl+N' }),
    it('a:chat', 'Go to Chat', <MessageCircle size={I} />, () => actions.space('chat'), { keys: 'Ctrl+1' }), it('a:code', 'Go to Code', <Code2 size={I} />, () => actions.space('code'), { keys: 'Ctrl+2' }),
    ...NAV.map(n => it(`v:${n.view}`, `Open ${n.label}`, <n.icon size={I} />, () => st().setView(n.view))),
    it('v:presets', 'Open the prompt library', <TextQuote size={I} />, () => st().setView('presets')), it('v:compare', 'Compare AIs side by side', <MessageCircle size={I} />, () => st().setView('compare')),
    it('a:model', 'Choose the AI', <Search size={I} />, actions.pickModel, { keys: 'Ctrl+M' }), it('a:side', 'Show or hide the sidebar', <PanelLeft size={I} />, actions.sidebar, { keys: 'Ctrl+B' }),
    it('a:panel', 'Show or hide the side panel', <PanelRight size={I} />, togglePanel), it('a:changes', 'Open Changes', <FileDiff size={I} />, () => showTab(T.CHANGES), { keys: 'Ctrl+Shift+D' }), it('a:eye', 'Open Eye beside the conversation', <Eye size={I} />, () => showTab(T.EYE), { keys: 'Ctrl+Shift+B' }),
    it('a:term', 'Open the terminal', <SquareTerminal size={I} />, () => showTab(T.TERMINAL), { keys: 'Ctrl+`' }), it('a:find', 'Search in the project', <Search size={I} />, () => { showTab(T.FILES); usePanel.setState(p => ({ search: p.search + 1 })) }, { keys: 'Ctrl+Shift+F' }),
    it('a:sidechat', 'Open the side chat', <MessagesSquare size={I} />, () => showTab(T.SIDE), { keys: 'Ctrl+;' }), it('a:running', 'Open background tasks', <Workflow size={I} />, () => showTab(T.RUNNING)), it('a:board', 'Open the tasks board', <ListTodo size={I} />, () => showTab(T.BOARD)),
    it('a:theme', 'Switch theme', <SunMoon size={I} />, nextTheme),
    it('a:check', 'Check the connections again', <RefreshCw size={I} />, () => { st().setView('connections'); void st().guard(async () => useStore.setState({ providers: await api.providersStatus(true) })) }),
    ...TABS.map(([t, l]) => it(`s:${t}`, `Settings: ${l}`, <Settings2 size={I} />, () => openSettings(t), t === 'profile' ? { keys: 'Ctrl+,' } : {})),
  ]
}
const fileCache = new Lru<string, Item[]>('quick open', 1)
const openPath = (root: string, rel: string) => { const s = st(); if (s.space !== 'code') s.setSpace('code'); else if (!isWork(s.view)) goWork(); st().openFile(`${root}\\${rel.replaceAll('/', '\\')}`) }

function Panel({ shut }: { shut: () => void }) {
  const [back] = useState(() => document.activeElement)
  const close = () => { shut(); if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true }) }
  const mode = useShell(s => s.paletteMode), files = mode === 'files', root = workRoot()
  const sessions = useStore(s => s.sessions), models = useStore(s => s.models), projects = useStore(s => s.projects), prompts = useStore(s => s.settings?.prompts)
  const [text, setText] = useState(''), [hot, setHot] = useState(0), [paths, setPaths] = useState<Item[] | null>(() => (root ? fileCache.get(root) ?? null : null)), q = useDeferredValue(text.trim().toLowerCase())
  const box = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), kbd = useRef(false)
  useLayer(true, close, () => [box.current])
  useEffect(() => { setText(''); setHot(0) }, [mode])
  useEffect(() => {
    if (!root) return
    let live = true
    void st().guard(async () => {
      const l = (await api.fsFiles(root)).map(p => { const i = p.lastIndexOf('/') + 1; return { id: `f:${p}`, label: p.slice(i), sub: p.slice(0, Math.max(0, i - 1)), low: p.toLowerCase(), icon: <File size={15} />, run: () => openPath(root, p) } satisfies Item })
      fileCache.set(root, l); if (live) setPaths(l)
    })
    return () => { live = false }
  }, [root])
  const groups = useMemo<[string, Item[]][]>(() => [
    ['Actions', commands()],
    ['Sessions', sessions.filter(s => !s.archived).map(s => it(`x:${s.id}`, s.title || 'New session', s.brand ? <Logo brand={s.brand} /> : <MessageCircle size={16} />, () => void st().openSession(s.id), { hint: `${s.space === 'code' ? 'Code' : 'Chat'}, ${ago(s.updatedAt)}` }))],
    ['AIs', models.map(m => it(`m:${m.key}`, m.name, <Logo brand={m.brand} />, () => { if (!isWork(st().view)) goWork(); st().selectModel(m.key) }, { hint: m.company }))],
    ['Projects', projects.map(p => it(`p:${p.path}`, p.name, <Folder size={16} />, () => { actions.space('code'); st().newSession('code'); void st().openProject(p.path) }, { hint: p.path }))],
    ['Settings', INDEX.map(([t, l, more]) => it(`i:${t}:${l}`, l, <Settings2 size={16} />, () => openSettings(t, l), { hint: TAB_NAME[t], low: `${l} ${more}`.toLowerCase() }))],
    ['Saved prompts', (prompts ?? []).map(p => it(`t:${p.id}`, p.name, <TextQuote size={16} />, () => { goWork(); st().draft(p.text) }, { hint: p.text }))],
  ], [sessions, models, projects, prompts])
  const shown = useMemo<Shown[]>(() => {
    const pick = (group: string, l: Item[], max: number) => ({ group, l: top(l, x => (group === 'Files' ? score(q, x.low, x.low.lastIndexOf('/') + 1) : score(q, x.low)), max) })
    const flat = (g: { group: string; l: { x: Item; s: number }[] }[]) => g.flatMap(({ group, l }) => l.map(({ x }) => ({ item: x, group, hl: group === 'Files' ? marks(q, x.low, x.low.lastIndexOf('/') + 1).map(i => i - (x.sub ? x.sub.length + 1 : 0)) : marks(q, x.low) })))
    if (files) return q ? flat([pick('Files', paths ?? [], 60)]) : flat([{ group: 'Files', l: (paths ?? []).slice(0, 60).map(x => ({ x, s: 1 })) }])
    if (!q) return flat([pick('Sessions', groups[1][1], 5), pick('Actions', groups[0][1], 9)])
    return flat([...groups.map(([g, l]) => pick(g, l, 6)), ...(q.length > 1 ? [pick('Files', paths ?? [], 8)] : [])].filter(g => g.l.length).sort((a, b) => b.l[0].s - a.l[0].s))
  }, [q, files, paths, groups])
  useEffect(() => setHot(0), [q, files])
  useEffect(() => { if (kbd.current) list.current?.querySelector('.is-hot')?.scrollIntoView({ block: 'nearest' }) }, [hot])
  const run = (s?: Shown) => { if (!s) return; close(); s.item.run() }
  const key = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const n = shown.length, go = (i: number) => { e.preventDefault(); kbd.current = true; setHot(i) }
    if (e.key === 'ArrowDown' && n) go((hot + 1) % n); else if (e.key === 'ArrowUp' && n) go((hot - 1 + n) % n); else if (e.key === 'PageDown') go(Math.min(n - 1, hot + 8)); else if (e.key === 'PageUp') go(Math.max(0, hot - 8))
    else if (e.key === 'Enter') { e.preventDefault(); run(shown[hot]) } else if (e.key === 'Tab') e.preventDefault()
  }
  return (
    <motion.div className="sh-pal-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: .1 } }} transition={{ duration: .12 }}>
      <motion.div ref={box} className="sh-pal" role="dialog" aria-label={files ? 'Open a file' : 'Search everything'} initial={{ opacity: 0, y: -10, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }} transition={{ type: 'spring', stiffness: 640, damping: 42 }} onKeyDown={key}>
        <div className="sh-pal-in"><Search size={17} /><input autoFocus value={text} onChange={e => setText(e.target.value)} role="combobox" aria-expanded aria-controls="sh-pal-list" aria-activedescendant={shown[hot] ? `sh-pal-${hot}` : undefined} aria-label={files ? 'File name' : 'Search'} spellCheck={false} placeholder={files ? 'Open a file by name' : 'Search sessions, files, AIs and actions'} />{files && root && !paths && <Spinner size={15} label="Listing files" />}</div>
        <div ref={list} id="sh-pal-list" role="listbox" aria-label="Results" className="sh-pal-list">
          {shown.map((s, i) => (
            <div key={s.item.id}>
              {(i === 0 || shown[i - 1].group !== s.group) && <div className="sh-pal-group" role="presentation">{s.group === 'Sessions' && !q ? 'Recent' : s.group}</div>}
              <div id={`sh-pal-${i}`} role="option" aria-selected={i === hot} className={cx('sh-pal-item', i === hot && 'is-hot')} onPointerMove={() => { kbd.current = false; if (hot !== i) setHot(i) }} onClick={() => run(s)}>
                <span className="sh-pal-icon">{s.item.icon}</span><span className="sh-pal-label">{hl(s.item.label, s.hl)}</span>
                <span className="sh-pal-hint">{s.item.sub ?? s.item.hint}</span>{s.item.keys && <Kbd>{s.item.keys}</Kbd>}{i === hot && !s.item.keys && <CornerDownLeft size={13} />}
              </div>
            </div>
          ))}
          {!shown.length && (!files || paths || !root) && <p className="sh-none">{files && !root ? 'Open a project folder in Code first.' : q ? `Nothing matches “${text.trim()}”.` : 'This folder has no files yet.'}</p>}
        </div>
      </motion.div>
    </motion.div>
  )
}
function hl(t: string, at: number[]): ReactNode {
  if (!at.length) return t
  const on = new Set(at), out: ReactNode[] = []
  for (let i = 0, j = 0; i < t.length; i = j) { const h = on.has(i); while (j < t.length && on.has(j) === h) j++; out.push(h ? <b key={i}>{t.slice(i, j)}</b> : t.slice(i, j)) }
  return out
}
export function Palette() {
  const open = useStore(s => s.paletteOpen)
  return createPortal(<AnimatePresence>{open && <Panel key="p" shut={() => useStore.setState({ paletteOpen: false })} />}</AnimatePresence>, document.body)
}
