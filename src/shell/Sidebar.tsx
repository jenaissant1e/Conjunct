import { memo, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { Archive, ArchiveRestore, ArrowLeft, ArrowLeftRight, Blocks, BookOpen, CalendarClock, Check, ChevronRight, Drama, ChartNoAxesColumn, Code2, Download, Ellipsis, Eye, LibraryBig, MessageCircle, Pencil, Pin, PinOff, Plug, Plus, Search, Settings2, Shapes, Trash2, X, type LucideIcon, ImageDown, SquareKanban, Trophy, Users } from 'lucide-react'
import { shareChat } from '../share/ShareChat'
import { FriendsList } from '../friends/Friends'
import { openFriends } from '../friends/state'
import { api } from '../lib/api'
import { useStore, type View } from '../lib/store'
import type { SessionMeta } from '../lib/types'
import { Avatar, Button, confirm, contextMenu, cx, IconButton, Logo, Menu, type MenuItem } from '../ui'
import { applyPreset, needPresets, showPreset, useActivePreset, usePresets } from '../presets/library'
import { openHelper, useHelpers, useHelpersOf } from '../chat/helpers'
import { ACTIVE } from '../chat/logic/steps'
import { Dot, STATE } from '../panel/agentState'
import { actions } from './shortcuts'
import { clampSide, clicked, group, hover, SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, startClock, toggleSection, useClock, useHover, useSections, type Press } from './side'
import { ago, openSettings, setSidebarWidth, useShell } from './state'
import { isReduced } from './theme'

export const NAV: { view: View; label: string; icon: LucideIcon }[] = [
  { view: 'vault', label: 'Vault', icon: BookOpen }, { view: 'artifacts', label: 'Artifacts', icon: Shapes }, { view: 'browser', label: 'Eye', icon: Eye }, { view: 'extensions', label: 'Plugins', icon: Blocks },
  { view: 'board', label: 'Agents board', icon: SquareKanban }, { view: 'rankings', label: 'AI leaderboard', icon: Trophy }, { view: 'agents', label: 'Agents', icon: Drama }, { view: 'automations', label: 'Automations', icon: CalendarClock }, { view: 'usage', label: 'Usage', icon: ChartNoAxesColumn }, { view: 'transfer', label: 'Transfer', icon: ArrowLeftRight }, { view: 'connections', label: 'Connections', icon: Plug },
]
const st = () => useStore.getState()

async function exportSession(s: SessionMeta) {
  await st().guard(async () => {
    if (!isTauri()) throw 'Exporting needs the desktop app.'
    const path = await save({ title: 'Export session', defaultPath: `${(s.title || 'Session').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim()}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] })
    if (!path) return
    await api.sessionExport(s.id, path); st().toast('Session exported.', 'ok')
  })
}
async function removeSession(s: SessionMeta) {
  const wt = s.worktree ? ' Its separate copy of the project is not removed.' : ''
  if (await confirm({ title: 'Delete this session?', body: `“${s.title || 'New session'}” and its ${s.messageCount} messages will be gone for good. Files in your project stay as they are.${wt}`, action: 'Delete session', danger: true })) await st().deleteSession(s.id)
}
const menuFor = (s: SessionMeta, rename: () => void): MenuItem[] => [
  { label: 'Rename', icon: <Pencil size={15} />, shortcut: 'F2', onSelect: rename },
  { label: s.pinned ? 'Unpin' : 'Pin to top', icon: s.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => void st().patchSession(s.id, { pinned: !s.pinned }) },
  { label: s.archived ? 'Move out of the archive' : 'Archive', icon: s.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />, onSelect: () => void st().patchSession(s.id, { archived: !s.archived }) },
  { label: 'Share as a picture', icon: <ImageDown size={15} />, onSelect: () => void shareChat(s.id) },
  { label: 'Export', icon: <Download size={15} />, onSelect: () => void exportSession(s) }, 'sep',
  { label: 'Delete', icon: <Trash2 size={15} />, shortcut: 'Del', danger: true, onSelect: () => void removeSession(s) },
]

const Ago = ({ t }: { t: number }) => <>{useClock(() => ago(t))}</>
/** Listens only to what concerns this one conversation, so a reply streaming elsewhere never draws the list again. */
const Row = memo(function Row({ s, sub, showSpace }: { s: SessionMeta; sub?: string; showSpace?: boolean }) {
  const active = useStore(x => (x.opening ?? x.session?.id) === s.id), busy = useStore(x => !!x.busy[s.id]), asks = useStore(x => x.permissions.some(p => p.sessionId === s.id)), wonders = useHelpers(h => !!h.asks[s.id]) && !busy
  const [edit, setEdit] = useState(false), title = s.title || 'New session', second = asks ? 'Needs your approval' : wonders ? 'Needs your answer' : sub
  const rename = () => setEdit(true)
  const commit = (v: string) => { setEdit(false); const t = v.trim(); if (t && t !== s.title) void st().patchSession(s.id, { title: t }) }
  const icon = <span className={cx('sh-row-icon', busy && 'is-busy')}>{s.brand ? <Logo brand={s.brand} size={15} /> : s.space === 'code' ? <Code2 size={15} /> : <MessageCircle size={15} />}</span>
  if (edit) return (
    <div className="sh-row is-active">{icon}
      <input className="sh-rename" aria-label="Session name" defaultValue={s.title} maxLength={120} autoFocus onFocus={e => e.target.select()} onBlur={e => commit(e.target.value)}
        onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = s.title; e.currentTarget.blur() } }} />
    </div>
  )
  return <>
    <div className={cx('sh-row', active && 'is-active', second && 'has-sub')} data-session={s.id} onContextMenu={e => contextMenu(e, menuFor(s, rename))} onPointerEnter={() => hover(s.id)}>
      <button type="button" className="sh-row-open" aria-current={active || undefined} onFocus={() => hover(s.id)} onDoubleClick={rename} onKeyDown={e => {
        if (e.key === 'F2') { e.preventDefault(); rename() }
        if (e.key === 'Delete') { e.preventDefault(); const next = near(e.currentTarget, 1) ?? near(e.currentTarget, -1); void removeSession(s).then(() => { if (!st().sessions.some(x => x.id === s.id)) next?.focus() }) }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); near(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1)?.focus() }
      }}>
        {icon}
        <span className="sh-row-text"><span className="sh-row-title">{title}</span>{second && <span className={cx('sh-row-sub', (asks || wonders) && 'is-ask')}>{second}</span>}</span>
        {busy ? <span className="sr-only">Replying</span> : <span className="sh-row-time">{showSpace ? (s.space === 'code' ? 'Code' : 'Chat') : <Ago t={s.updatedAt} />}</span>}
        {(asks || wonders) && <span className="sh-ask" aria-hidden />}
      </button>
      <button type="button" className="sh-row-more" aria-label={`Options for ${title}`} tabIndex={-1} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); contextMenu({ preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(), clientX: r.left, clientY: r.bottom + 2 }, menuFor(s, rename)) }}><Ellipsis size={15} /></button>
    </div>
    <Helpers id={s.id} open={active} />
  </>
})
/** Agents this conversation started: all of them while it is open, else only those still at work. */
function Helpers({ id, open }: { id: string; open: boolean }) {
  const all = useHelpersOf(id), shown = useHelpers(h => (h.shown?.session === id ? h.shown.id : null)), list = open ? all : all.filter(ACTIVE)
  if (!list.length) return null
  return <div className="sh-helpers" role="group" aria-label="Agents of this conversation">{list.slice(0, 12).map(h => (
    <button key={h.id} type="button" className={cx('sh-helper', open && shown === h.id && 'is-active')} title={h.task || undefined} onClick={() => void openHelper(id, h.id)}><Dot h={h} /><span>{h.name}</span><small>{h.state === 'working' ? h.step || STATE.working : h.state === 'waiting' ? 'Waiting' : STATE[h.state]}</small></button>
  ))}{list.length > 12 && <small className="sh-helper-more">and {list.length - 12} more</small>}</div>
}
/** The row before or after this one, whatever section it is in. */
function near(el: HTMLElement, d: 1 | -1): HTMLElement | undefined { const all = [...(el.closest('.sh-list')?.querySelectorAll<HTMLElement>('.sh-row-open') ?? [])]; return all[all.indexOf(el) + d] }

/** A heading that folds what is under it, and remembers that. */
function Section({ name, extra, children }: { name: string; extra?: ReactNode; children: ReactNode }) {
  const shut = useSections(s => !!s.closed[name])
  return <section aria-label={name}><div className="sh-sec"><h3><button type="button" aria-expanded={!shut} onClick={() => toggleSection(name)}>{name}<ChevronRight size={12} aria-hidden /></button></h3>{extra}</div>{!shut && children}</section>
}

const places = new Map<string, number>()      // how far each list was scrolled
function Sessions({ query, archived, setArchived }: { query: string; archived: boolean; setArchived: (b: boolean) => void }) {
  const sessions = useStore(s => s.sessions), space = useStore(s => s.space), projects = useStore(s => s.projects), today = useClock(c => new Date(c.now).toDateString())
  const [hits, setHits] = useState<{ q: string; map: Map<string, string> } | null>(null), q = query.trim().toLowerCase(), box = useRef<HTMLDivElement>(null), press = useRef<Press | null>(null), own = useRef<string | null>(null)
  const where = q ? 'search' : `${space}:${archived}`, shownId = useStore(s => s.opening ?? s.session?.id)
  useEffect(() => {
    if (q.length < 2) return setHits(null)
    let live = true
    const t = setTimeout(() => void st().guard(async () => { const r = await api.sessionsSearch(q); if (live) setHits({ q, map: new Map(r.map(h => [h.sessionId, h.snippet])) }) }), 160)
    return () => { live = false; clearTimeout(t) }
  }, [q])
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = where === 'search' ? 0 : places.get(where) ?? 0 }, [where])
  // Opened from somewhere else, such as the search window: bring its row into view. A click in the list itself never moves the list.
  useEffect(() => { if (shownId && shownId !== own.current) box.current?.querySelector(`[data-session="${CSS.escape(shownId)}"]`)?.scrollIntoView({ block: 'nearest' }); own.current = null }, [shownId])
  const groups = useMemo(() => group(sessions.filter(s => s.space === space && s.archived === archived)), [sessions, space, archived, today])
  const name = (p?: string) => p && (projects.find(x => x.path === p)?.name ?? p.split(/[\\/]/).pop())
  const row = (s: SessionMeta, sub?: string, showSpace = false) => <Row key={s.id} s={s} sub={sub ?? (s.space === 'code' ? name(s.project) : undefined)} showSpace={showSpace} />
  const rowAt = (t: EventTarget) => (t instanceof Element && t.closest('.sh-row-open')?.closest<HTMLElement>('[data-session]')?.dataset.session) || null
  let body: ReactNode
  if (q) {
    const byTitle = sessions.filter(s => s.title.toLowerCase().includes(q)), seen = new Set(byTitle.map(s => s.id)), text = (s: SessionMeta) => hits?.map.get(s.id), inText = sessions.filter(s => !seen.has(s.id) && text(s) !== undefined)
    const waiting = q.length > 1 && hits?.q !== q
    body = <>
      {byTitle.length > 0 && <section><h3>Sessions</h3>{byTitle.map(s => row(s, undefined, true))}</section>}
      {inText.length > 0 && <section><h3>In messages</h3>{inText.map(s => row(s, (text(s) ?? '').replace(/\s+/g, ' ').trim(), true))}</section>}
      {!byTitle.length && !inText.length && <p className="sh-none">{waiting ? 'Searching the messages' : <>Nothing matches “{query.trim()}”.</>}</p>}
    </>
  } else {
    const old = sessions.filter(s => s.space === space && s.archived).length
    body = <>
      {archived && <button type="button" className="sh-back" onClick={() => setArchived(false)}><ArrowLeft size={14} />Archived sessions</button>}
      {groups.map(([g, l]) => <Section key={g} name={g}>{l.map(s => row(s))}</Section>)}
      {!groups.length && <p className="sh-none">{archived ? 'The archive is empty.' : space === 'code' ? 'Code sessions appear here once you ask for something in a project.' : 'Your chats appear here once you send a message.'}</p>}
      {!archived && old > 0 && <button type="button" className="sh-archived" onClick={() => setArchived(true)}><Archive size={14} />Archived<span>{old}</span></button>}
    </>
  }
  return (
    <div className="sh-list" ref={box} onScroll={e => { if (where !== 'search') places.set(where, e.currentTarget.scrollTop) }} onPointerLeave={() => hover(null)}
      onPointerDown={e => { const id = e.button === 0 ? rowAt(e.target) : null; press.current = id ? { id, x: e.clientX, y: e.clientY } : null }}
      onClick={e => { const id = clicked(press.current, rowAt(e.target), e); press.current = null; if (id) { own.current = id; void st().openSession(id) } }}>{body}</div>
  )
}

/** What the conversation under the pointer, or else the open one, works with. Only there while one is open, so the list never jumps. */
function Context() {
  const open = useStore(x => !!(x.opening ?? x.session)), id = useHover(h => h.id), s = useStore(x => { const want = id ?? x.opening ?? x.session?.id; return want ? x.sessions.find(m => m.id === want) : undefined })
  const model = useStore(x => x.models.find(m => m.key === s?.modelKey)?.name), preset = usePresets(p => (s?.preset ? p.list?.find(x => x.id === s.preset)?.title : undefined))
  const facts = s && [model, s.project?.split(/[\\/]/).pop(), s.worktree?.branch, preset, `${s.messageCount} ${s.messageCount === 1 ? 'message' : 'messages'}`].filter(Boolean).join(' · ')
  if (!open || !s) return null
  return <Section name="Context"><div className="sh-context"><b>{s.title || 'New session'}</b><span title={facts}>{facts}</span><span>{s.preview}</span></div></Section>
}

function Library() {
  const list = usePresets(s => s.list), active = useActivePreset(), view = useStore(s => s.view), picked = usePresets(s => s.picked), shut = useSections(s => !!s.closed['Prompt library'])
  useEffect(() => { if (!shut) needPresets() }, [shut])
  return (
    <Section name="Prompt library" extra={<IconButton label="Open the prompt library" size="s" onClick={() => st().setView('presets')}><LibraryBig size={14} /></IconButton>}>
      <div className="sh-lib">{list?.map(p => (
        <button key={p.id} type="button" className={cx('sh-nav-item', view === 'presets' && picked === p.id && 'is-active')} onClick={() => showPreset(p.id)} onContextMenu={e => contextMenu(e, [p.id === active?.id ? { label: 'Detach from this chat', onSelect: () => void applyPreset(null) } : { label: 'Use in this chat', onSelect: () => void applyPreset(p.id) }])}><span>{p.title}</span>{p.id === active?.id && <Check size={14} aria-label="In use" />}</button>
      ))}{list && !list.length && <p className="sh-none">No presets yet.</p>}</div>
    </Section>
  )
}

function Me() {
  const name = useStore(s => s.settings?.profile.name.trim()), on = useShell(s => s.settingsOpen), down = useStore(s => s.providers.filter(p => p.enabled && (p.state === 'signedOut' || p.state === 'error')).length)
  return (
    <button type="button" className={cx('sh-me', on && 'is-active')} aria-current={on || undefined} onClick={() => openSettings()} aria-label="Settings">
      <Avatar size={26} /><span className="sh-me-name">{name || 'Set your name'}</span>{down > 0 && <span className="sr-only">A connection needs attention</span>}<Settings2 size={15} />
    </button>
  )
}

/** Three tools stay in view; the others are one click away, and in Ctrl+K. */
const FIRST = 3
function Nav() {
  const view = useStore(s => s.view), setView = useStore(s => s.setView), bad = useStore(s => s.providers.some(p => p.enabled && (p.state === 'signedOut' || p.state === 'error')))
  const rest = NAV.slice(FIRST), here = rest.find(n => n.view === view)
  return (
    <Section name="Tools"><nav className="sh-nav" aria-label="Tools">
        {NAV.slice(0, FIRST).map(n => (
          <button key={n.view} type="button" className={cx('sh-nav-item', view === n.view && 'is-active')} aria-current={view === n.view || undefined} title={n.label} aria-label={n.label} onClick={() => setView(n.view)}><n.icon size={16} /><span>{n.label}</span></button>
        ))}
        <Menu label="More tools" items={rest.map(n => ({ label: n.view === 'connections' && bad ? 'Connections (needs attention)' : n.label, icon: <n.icon size={15} />, onSelect: () => setView(n.view) }))} trigger={
          <button type="button" title="More tools" className={cx('sh-nav-item', here && 'is-active')} aria-label={`${here ? `${here.label}. ` : ''}More tools${bad ? ', a connection needs attention' : ''}`}>{here ? <here.icon size={16} /> : <Ellipsis size={16} />}<span>{here?.label ?? 'More'}</span>{bad && <i className="sh-ask" />}<ChevronRight className="sh-nav-more" size={14} /></button>
        } />
      </nav></Section>
  )
}

export function Sidebar() {
  const open = useStore(s => s.sidebarOpen), space = useStore(s => s.space), width = useShell(s => s.sidebarWidth), [query, setQuery] = useState(''), [archived, setArchived] = useState(false), ref = useRef<HTMLElement>(null), first = useRef(true), dq = useDeferredValue(query)
  useEffect(() => setArchived(false), [space])
  useEffect(startClock, [])
  // The layout changes at once; both sides then glide into place with transforms only.
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return }
    const main = ref.current?.nextElementSibling; if (!main || isReduced()) return
    const kf = [{ transform: `translateX(${open ? -width : width}px)` }, { transform: 'none' }], o: KeyframeAnimationOptions = { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' }
    ref.current!.animate(kf, o); main.animate(kf, o).onfinish = () => window.dispatchEvent(new Event('resize'))
  }, [open])
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const h = e.currentTarget, x0 = e.clientX, body = document.querySelector<HTMLElement>('.sh-body')!; let w = width, moved = false
    h.setPointerCapture(e.pointerId); document.body.classList.add('ui-resize-x')
    const move = (ev: PointerEvent) => { if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true; w = clampSide(width + ev.clientX - x0); body.style.setProperty('--side-w', `${w}px`) }
    const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('lostpointercapture', up); document.body.classList.remove('ui-resize-x'); if (moved) setSidebarWidth(w) }
    h.addEventListener('pointermove', move); h.addEventListener('lostpointercapture', up)
  }
  return (
    <aside ref={ref} className="sh-side" data-open={open} inert={!open} aria-label="Sidebar">
      <div className="sh-side-top">
        <Button icon={<Plus size={16} />} className="sh-new" onClick={actions.newSession}>{space === 'code' ? 'New code session' : 'New chat'}<kbd>Ctrl N</kbd></Button>
        <div className="sh-search"><Search size={14} /><input aria-label="Search sessions" placeholder="Search sessions" value={query} spellCheck={false} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') } }} />{query && <IconButton label="Clear" size="s" onClick={() => setQuery('')}><X size={13} /></IconButton>}</div>
      </div>
      <Sessions query={dq} archived={archived} setArchived={setArchived} />
      <div className="sh-low"><Section name="Friends" extra={<IconButton label="Open friends" size="s" onClick={() => openFriends()}><Users size={14} /></IconButton>}><FriendsList /></Section><Library /><Context /><Nav /></div><Me />
      <div className="sh-grip" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" title="Drag to resize, double-click to reset" aria-valuenow={width} aria-valuemin={SIDE_MIN} aria-valuemax={SIDE_MAX} tabIndex={0} onPointerDown={drag} onDoubleClick={() => setSidebarWidth(SIDE_DEFAULT)} onKeyDown={e => { const d = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0; if (d) { e.preventDefault(); setSidebarWidth(width + d) } }} />
    </aside>
  )
}
