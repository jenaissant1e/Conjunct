import { Bookmark, Download, FileUp, Folder, FolderOpen, FolderPlus, History, MonitorDot, MoreHorizontal, Pencil, Search, ShieldAlert, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { EyeBookmark, EyeRule, EyeVisit } from '../lib/types'
import { Button, confirm, contextMenu, cx, Dialog, Empty, IconButton, Menu, Select, Spinner, Switch, TextField, type MenuItem } from '../ui'
import { hostOf, when } from '../tools/ext'
import { pickFile } from '../tools/pick'
import { dropBookmark, folderOptions, saveBookmark } from './Address'
import { byDay, DAY, downloadLine, ENGINES, KIND, pretty, progress, target, type Engine, type Own } from './logic'
import { EyeMark, Row, SiteIcon } from './parts'
import { download, loadIcons, openNew, openOwn, refreshBookmarks, refreshDownloads, setDark, setPrefs, useEye, type Tab } from './store'

type Go = (url: string, newTab?: boolean) => void
const guard = <T,>(f: () => Promise<T>) => useStore.getState().guard(f)
const far = (e: React.MouseEvent) => e.ctrlKey || e.button === 1

/* ---------- start ---------- */
const PORTS = [3000, 3001, 4173, 4200, 4321, 5000, 5173, 5174, 8000, 8080, 8081, 8888]
export function Start({ tab, onGo }: { tab: Tab; onGo: Go }) {
  const engine = useEye(s => s.prefs.engine), marks = useEye(s => s.bookmarks), [q, setQ] = useState(''), [top, setTop] = useState<EyeVisit[] | null>(null), [recent, setRecent] = useState<EyeVisit[]>([]), [local, setLocal] = useState<number[]>([])
  useEffect(() => {
    if (tab.private) return
    void Promise.all([api.browserHistory('', 8, { top: true }), api.browserHistory('', 6)]).then(([t, r]) => { setTop(t); setRecent(r); void loadIcons([...t, ...r].map(v => v.url)) }, () => setTop([]))
  }, [tab.key])
  useEffect(() => {
    let live = true; const look = () => void api.localSites(PORTS).then(l => { if (live) setLocal(l) }, () => {})
    const t = setInterval(() => { if (!document.hidden) look() }, 6000); look(); return () => { live = false; clearInterval(t) }
  }, [])
  const saved = marks.filter(b => b.url).slice(0, 8)
  const Tile = ({ url, title }: { url: string; title: string }) => <button type="button" className="ey-tile" title={url} onClick={e => onGo(url, far(e))} onAuxClick={e => { if (e.button === 1) onGo(url, true) }}><SiteIcon url={url} size={20} /><span>{title || hostOf(url)}</span></button>
  return (
    <div className="ey-page ey-start"><div>
      <header><EyeMark lively /><h1>{tab.private ? 'Private tab' : 'Eye'}</h1></header>
      <form role="search" onSubmit={e => { e.preventDefault(); if (q.trim()) onGo(target(q, engine).url) }}><Search size={17} aria-hidden /><input autoFocus aria-label="Search the web or enter an address" placeholder={`Search ${ENGINES[engine].name} or enter an address`} value={q} onChange={e => setQ(e.target.value)} spellCheck={false} autoComplete="off" /></form>
      {tab.private ? <p className="ey-private">Pages here are not added to history, and their cookies are gone when the last private tab closes. Files you download stay. Websites and your network can still see your visits.</p> : <>
        {!!local.length && <section><h2>Running on this PC</h2><div className="ey-tiles">{local.map(p => <button type="button" key={p} className="ey-tile" onClick={e => onGo(`http://localhost:${p}`, far(e))}><MonitorDot size={20} /><span>localhost:{p}</span></button>)}</div></section>}
        {!!saved.length && <section><h2>Bookmarks</h2><div className="ey-tiles">{saved.map(b => <Tile key={b.id} url={b.url!} title={b.title} />)}</div></section>}
        {!!top?.length && <section><h2>Most visited</h2><div className="ey-tiles">{top.map(v => <Tile key={v.id} url={v.url} title={v.title} />)}</div></section>}
        {!!recent.length && <section><div className="ey-sec"><h2>Recent</h2><Button size="s" variant="ghost" onClick={() => openOwn('eye:history')}>All history</Button></div><ul className="ey-rows">{recent.map(v => <Row key={v.id} icon={<SiteIcon url={v.url} />} title={v.title || hostOf(v.url)} sub={pretty(v.url).join('')} onOpen={e => onGo(v.url, far(e))} end={<time>{when(v.at)}</time>} />)}</ul></section>}
        {top && !top.length && !saved.length && <p className="ey-private">Pages you visit and bookmark show up here. They are kept only on this PC.</p>}
      </>}
    </div></div>
  )
}

/* ---------- history ---------- */
function HistoryPage({ onGo }: { onGo: Go }) {
  const [q, setQ] = useState(''), [list, setList] = useState<EyeVisit[] | null>(null), [more, setMore] = useState(false), [clear, setClear] = useState(false), N = 100
  const load = async (before?: number) => { const l = await guard(() => api.browserHistory(q, N, { before })); if (!l) return setList(x => x ?? []); setMore(l.length === N); setList(x => (before ? [...(x ?? []), ...l] : l)); void loadIcons(l.map(v => v.url)) }
  useEffect(() => { const t = setTimeout(() => void load(), q ? 150 : 0); return () => clearTimeout(t) }, [q])
  const forget = async (ids: number[]) => { await guard(() => api.browserHistoryDelete(ids)); setList(l => l?.filter(v => !ids.includes(v.id)) ?? null) }
  return <>
    <div className="ey-tools"><TextField icon={<Search size={15} />} aria-label="Search history" placeholder="Search history" value={q} onChange={e => setQ(e.target.value)} /><Button icon={<Trash2 size={15} />} onClick={() => setClear(true)}>Clear browsing data</Button></div>
    {!list ? <Spinner label="Loading history" /> : !list.length ? <Empty icon={<History size={22} />} title={q ? 'Nothing found' : 'No history yet'} body={q ? 'Try fewer or other words.' : 'Pages you visit are listed here, only on this PC.'} /> : byDay(list).map(d => (
      <section key={d.day}><div className="ey-sec"><h2>{d.day}</h2>{!q && <Button size="s" variant="ghost" onClick={() => void forget(d.items.map(v => v.id))}>Remove these</Button>}</div>
        <ul className="ey-rows">{d.items.map(v => <Row key={v.id} icon={<SiteIcon url={v.url} />} title={v.title || hostOf(v.url)} sub={pretty(v.url).join('')} onOpen={e => onGo(v.url, far(e))} end={<><time>{new Date(v.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time><IconButton size="s" label={`Remove ${v.title || v.url} from history`} onClick={() => void forget([v.id])}><X size={14} /></IconButton></>} />)}</ul></section>))}
    {more && !!list?.length && <Button onClick={() => void load(list[list.length - 1].at)}>Show more</Button>}
    <ClearDialog open={clear} onClose={() => { setClear(false); void load() }} />
  </>
}
export function ClearDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [since, setSince] = useState('day'), [what, setWhat] = useState({ history: true, cookies: false, cache: true, downloads: false }), [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true); const from = { hour: Date.now() - DAY / 24, day: Date.now() - DAY, week: Date.now() - 7 * DAY, month: Date.now() - 28 * DAY, all: 0 }[since]!
    const ok = await guard(async () => { await api.browserClear(what, from); return true }); setBusy(false); if (what.downloads) void refreshDownloads()
    if (ok) { useStore.getState().toast('Browsing data cleared.'); onClose() }
  }
  const items: [keyof typeof what, string, string][] = [['history', 'History', 'Pages visited and most visited'], ['cookies', 'Cookies and site data', 'Signs you out of websites in Eye'], ['cache', 'Cached pictures and files', 'Some pages load slower the next time'], ['downloads', 'Download list', 'The files themselves stay on this PC']]
  return (
    <Dialog open={open} onClose={onClose} title="Clear browsing data" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={!Object.values(what).some(Boolean)} onClick={() => void go()}>Clear</Button></>}>
      <div className="ey-clear"><Select label="From" value={since} options={[{ value: 'hour', label: 'The last hour' }, { value: 'day', label: 'The last 24 hours' }, { value: 'week', label: 'The last 7 days' }, { value: 'month', label: 'The last 4 weeks' }, { value: 'all', label: 'All time' }]} onChange={setSince} />
        {items.map(([k, t, d]) => <label key={k} className="ey-check"><input type="checkbox" checked={what[k]} onChange={e => setWhat({ ...what, [k]: e.target.checked })} /><span><strong>{t}</strong>{d}</span></label>)}<p>This cannot be undone. Bookmarks stay.</p></div>
    </Dialog>
  )
}

/* ---------- bookmarks ---------- */
export const removeBookmark = async (b: EyeBookmark) => {
  const inside = useEye.getState().bookmarks.filter(x => x.parent === b.id).length
  if (!b.url && inside && !(await confirm({ title: `Delete the folder ${b.title}?`, body: 'Everything in it is deleted too.', action: 'Delete', danger: true }))) return
  await dropBookmark(b.id)
}
export const bookmarkMenu = (b: EyeBookmark, edit: (b: EyeBookmark) => void): MenuItem[] => [...(b.url ? [{ label: 'Open in new tab', onSelect: () => void openNew(b.url!, { background: true }) }, { label: 'Open in private tab', onSelect: () => void openNew(b.url!, { private: true }) }, 'sep' as const] : []), { label: 'Edit', icon: <Pencil size={15} />, onSelect: () => edit(b) }, { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => void removeBookmark(b) }]
export function EditBookmark({ b, onClose }: { b: EyeBookmark | null; onClose: () => void }) {
  const marks = useEye(s => s.bookmarks), [d, setD] = useState<EyeBookmark | null>(b), folder = d?.url === undefined
  useEffect(() => { if (b) setD(b) }, [b])
  const save = async () => { if (d && (await saveBookmark({ ...d, url: d.url === undefined ? undefined : target(d.url, 'google').url }))) onClose() }
  return (
    <Dialog open={!!b} onClose={onClose} title={d?.id ? (folder ? 'Edit folder' : 'Edit bookmark') : folder ? 'New folder' : 'New bookmark'} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!d?.title.trim()} onClick={() => void save()}>Save</Button></>}>
      {d && <form className="ey-form" onSubmit={e => { e.preventDefault(); void save() }}><TextField label="Name" autoFocus value={d.title} onChange={e => setD({ ...d, title: e.target.value })} />{!folder && <TextField label="Address" value={d.url} onChange={e => setD({ ...d, url: e.target.value })} />}
        <Select label="Folder" value={d.parent ? String(d.parent) : ''} options={folderOptions(marks, d.id || undefined)} onChange={v => setD({ ...d, parent: v ? +v : undefined })} /><button type="submit" hidden /></form>}
    </Dialog>
  )
}
function BookmarksPage({ onGo }: { onGo: Go }) {
  const marks = useEye(s => s.bookmarks), [at, setAt] = useState<number | undefined>(), [q, setQ] = useState(''), [edit, setEdit] = useState<EyeBookmark | null>(null), [busy, setBusy] = useState(false)
  const here = marks.find(b => b.id === at), path: EyeBookmark[] = []; for (let b = here; b; b = marks.find(x => x.id === b!.parent)) path.unshift(b)
  const s = q.trim().toLowerCase(), list = marks.filter(b => (s ? `${b.title} ${b.url ?? ''}`.toLowerCase().includes(s) : b.parent === here?.id)).sort((a, b) => +!!a.url - +!!b.url)
  const load = async () => { const p = await guard(() => pickFile('Choose a bookmarks file', [{ name: 'Bookmarks file', extensions: ['html', 'htm'] }])); if (!p) return; setBusy(true); const n = await guard(() => api.browserBookmarksImport(p)); setBusy(false); await refreshBookmarks(); if (n !== undefined) useStore.getState().toast(n === 1 ? '1 bookmark imported.' : `${n} bookmarks imported.`) }
  return <>
    <div className="ey-tools"><TextField icon={<Search size={15} />} aria-label="Search bookmarks" placeholder="Search bookmarks" value={q} onChange={e => setQ(e.target.value)} /><Button icon={<FolderPlus size={15} />} onClick={() => setEdit({ id: 0, title: '', parent: here?.id })}>New folder</Button><Button icon={<FileUp size={15} />} loading={busy} onClick={() => void load()}>Import</Button></div>
    {!s && !!path.length && <nav className="ey-path" aria-label="Folder"><button type="button" onClick={() => setAt(undefined)}>Bookmarks bar</button>{path.map(b => <button type="button" key={b.id} onClick={() => setAt(b.id)}>{b.title}</button>)}</nav>}
    {list.length ? <ul className="ey-rows">{list.map(b => <Row key={b.id} icon={b.url ? <SiteIcon url={b.url} /> : <Folder size={16} />} title={b.title} sub={b.url ? pretty(b.url).join('') : `${marks.filter(x => x.parent === b.id).length} inside`} onOpen={e => { if (b.url) onGo(b.url, far(e)); else { setQ(''); setAt(b.id) } }} end={<Menu align="end" label={`Options for ${b.title}`} trigger={<IconButton size="s" label={`Options for ${b.title}`}><MoreHorizontal size={15} /></IconButton>} items={bookmarkMenu(b, setEdit)} />} />)}</ul>
      : <Empty icon={<Bookmark size={22} />} title={s ? 'Nothing found' : here ? 'This folder is empty' : 'No bookmarks yet'} body={s ? 'Try fewer or other words.' : 'Press the star in the address bar to save a page. You can also import a bookmarks file that another browser exported.'} />}
    <EditBookmark b={edit} onClose={() => setEdit(null)} />
  </>
}

/* ---------- downloads ---------- */
function DownloadsPage() {
  const list = useEye(s => s.downloads); useEffect(() => void refreshDownloads(), [])
  const old = list.filter(d => d.state !== 'active' && d.state !== 'ask')
  return <>
    <div className="ey-tools"><p>Files are saved in your Windows Downloads folder and never open by themselves.</p>{!!old.length && <Button onClick={() => void Promise.all(old.map(d => download(d, 'remove')))}>Clear list</Button>}</div>
    {!list.length ? <Empty icon={<Download size={22} />} title="No downloads yet" body="Files you download in Eye are listed here." /> : <ul className="ey-rows">{list.map(d => { const p = progress(d); return (
      <Row key={d.id} icon={d.risky ? <ShieldAlert size={16} /> : <Download size={16} />} title={d.name} sub={`${downloadLine(d)} · ${hostOf(d.url)}`} onOpen={d.state === 'done' && !d.missing && !d.risky ? () => void download(d, 'open') : undefined}
        end={<>{d.state === 'ask' && <><Button size="s" variant="ghost" onClick={() => void download(d, 'keep')}>Keep</Button><Button size="s" onClick={() => void download(d, 'discard')}>Discard</Button></>}
          {d.held && <Button size="s" onClick={() => void download(d, 'review')}>Review</Button>}
          {d.state === 'active' && <Button size="s" onClick={() => void download(d, 'cancel')}>Cancel</Button>}
          {d.state === 'done' && !d.missing && <IconButton size="s" label={`Show ${d.name} in its folder`} onClick={() => void download(d, 'folder')}><FolderOpen size={15} /></IconButton>}
          {d.state !== 'active' && d.state !== 'ask' && <IconButton size="s" label={`Remove ${d.name} from the list`} onClick={() => void download(d, 'remove')}><X size={14} /></IconButton>}</>}>
        {d.state === 'active' && <span className={cx('ey-progress', p === null && 'is-unknown')} role="progressbar" aria-label={`Progress of ${d.name}`} aria-valuenow={p === null ? undefined : Math.round(p * 100)}><i style={{ transform: `scaleX(${p ?? .3})` }} /></span>}
      </Row>) })}</ul>}
  </>
}

/* ---------- settings ---------- */
function SettingsPage() {
  const prefs = useEye(s => s.prefs), [rules, setRules] = useState<EyeRule[] | null>(null), [clear, setClear] = useState(false)
  const load = () => void guard(api.browserRules).then(r => setRules(r ?? [])); useEffect(load, [])
  return <>
    <div className="ey-set"><div><strong>Search engine</strong><span>Used for words typed in the address bar</span></div><Select<Engine> label="" value={prefs.engine} options={(Object.keys(ENGINES) as Engine[]).map(e => ({ value: e, label: ENGINES[e].name }))} onChange={engine => setPrefs({ engine })} /></div>
    <div className="ey-set"><div><strong>Bookmarks bar</strong><span>Shown under the address bar once you have bookmarks</span></div><Switch label="Bookmarks bar" checked={prefs.bar} onChange={bar => setPrefs({ bar })} /></div>
    <div className="ey-set"><div><strong>Bring back tabs</strong><span>Reopen the tabs of last time. Pinned tabs always come back</span></div><Switch label="Bring back tabs" checked={prefs.restore} onChange={restore => setPrefs({ restore })} /></div>
    <div className="ey-set"><div><strong>Dark websites</strong><span>Darkens sites that only have a light look. Some pictures and charts may look off</span></div><Switch label="Dark websites" checked={prefs.dark} onChange={setDark} /></div>
    <div className="ey-set"><div><strong>Browsing data</strong><span>Eye keeps its own sign-ins and history, apart from your other browsers</span></div><Button onClick={() => setClear(true)}>Clear</Button></div>
    <section><h2>Site permissions</h2>{!rules ? <Spinner label="Loading permissions" /> : rules.length ? <ul className="ey-rows">{rules.map(r => <Row key={r.origin + r.kind} icon={<SiteIcon url={r.origin} />} title={pretty(r.origin)[0]} sub={`${KIND[r.kind]?.name ?? r.kind}: ${r.allow ? 'allowed' : 'blocked'}`} end={<Button size="s" variant="ghost" onClick={() => void guard(() => api.browserRuleSet(r.origin, r.kind, null)).then(load)}>Forget</Button>} />)}</ul> : <p className="ey-dim">Sites have to ask before they use your camera, microphone, location, notifications or clipboard. Your answers are listed here.</p>}</section>
    <ClearDialog open={clear} onClose={() => setClear(false)} />
  </>
}
const TITLE: Record<Own, string> = { 'eye:history': 'History', 'eye:bookmarks': 'Bookmarks', 'eye:downloads': 'Downloads', 'eye:settings': 'Eye settings' }
export function OwnPage({ url, onGo }: { url: Own; onGo: Go }) {
  const top = useRef<HTMLHeadingElement>(null)
  return <div className="ey-page"><div><h1 ref={top}>{TITLE[url]}</h1>{url === 'eye:history' ? <HistoryPage onGo={onGo} /> : url === 'eye:bookmarks' ? <BookmarksPage onGo={onGo} /> : url === 'eye:downloads' ? <DownloadsPage /> : <SettingsPage />}</div></div>
}

/* ---------- bookmarks bar ---------- */
export function BookmarksBar({ onGo }: { onGo: Go }) {
  const marks = useEye(s => s.bookmarks), on = useEye(s => s.prefs.bar), [edit, setEdit] = useState<EyeBookmark | null>(null), root = marks.filter(b => !b.parent)
  if (!on || !root.length) return null
  const items = (p: number): MenuItem[] => { const l = marks.filter(b => b.parent === p && b.url).slice(0, 30), deep = marks.some(b => b.parent === p && !b.url); return [...l.map(b => ({ label: b.title, icon: <SiteIcon url={b.url!} />, onSelect: () => onGo(b.url!) })), ...(deep || !l.length ? [{ label: l.length ? 'More in Bookmarks' : 'Open Bookmarks', onSelect: () => openOwn('eye:bookmarks') }] : [])] }
  return (
    <div className="ey-marks" role="toolbar" aria-label="Bookmarks bar">{root.slice(0, 40).map(b => b.url
      ? <button type="button" key={b.id} title={`${b.title}\n${b.url}`} onClick={e => onGo(b.url!, far(e))} onAuxClick={e => { if (e.button === 1) onGo(b.url!, true) }} onContextMenu={e => contextMenu(e, bookmarkMenu(b, setEdit))}><SiteIcon url={b.url} size={14} /><span>{b.title}</span></button>
      : <Menu key={b.id} label={b.title} items={items(b.id)} trigger={<button type="button" onContextMenu={e => contextMenu(e, bookmarkMenu(b, setEdit))}><Folder size={14} /><span>{b.title}</span></button>} />)}
      <EditBookmark b={edit} onClose={() => setEdit(null)} /></div>
  )
}
