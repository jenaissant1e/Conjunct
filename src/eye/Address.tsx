import { Bookmark, CircleAlert, EyeOff, Globe, Lock, LockOpen, MonitorDot, Search, Star, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { EyeBookmark, EyeSite, EyeVisit } from '../lib/types'
import { Button, confirm, cx, IconButton, Popover, Segmented, Select, Spinner, TextField } from '../ui'
import { connection, ENGINES, hints, isWeb, KIND, pretty, target } from './logic'
import { SiteIcon } from './parts'
import { refreshBookmarks, useEye, type Tab } from './store'

const TONE = { ok: Lock, warn: LockOpen, bad: CircleAlert, none: Globe }
export function Address({ tab, onGo, onList }: { tab: Tab; onGo: (url: string, newTab?: boolean) => void; onList: (open: boolean) => void }) {
  const tabs = useEye(s => s.tabs), marks = useEye(s => s.bookmarks), engine = useEye(s => s.prefs.engine), focus = useEye(s => s.focus)
  const input = useRef<HTMLInputElement>(null), [typed, setTyped] = useState<string | null>(null), [open, setOpen] = useState(false), [at, setAt] = useState(0), [seen, setSeen] = useState<EyeVisit[]>([])
  const list = useMemo(() => (open && typed ? hints(typed, engine, tabs.filter(t => t.key !== tab.key), marks, seen) : []), [open, typed, engine, tabs, marks, seen, tab.key])
  const shown = open && list.length > 0
  useEffect(() => { onList(shown) }, [shown]); useEffect(() => () => onList(false), [])
  useEffect(() => { setTyped(null); setOpen(false) }, [tab.key])
  useEffect(() => { if (focus?.what === 'address') { input.current?.focus(); input.current?.select() } }, [focus])
  useEffect(() => {
    if (!open || !typed?.trim()) return setSeen([])
    let live = true; const t = setTimeout(() => void api.browserHistory(typed, 12, { top: true }).then(v => { if (live) setSeen(v) }, () => {}), 60)
    return () => { live = false; clearTimeout(t) }
  }, [typed, open])
  const done = () => { setTyped(null); setOpen(false); setAt(0) }
  const pick = (i: number, newTab = false) => {
    const h = list[i]; done(); input.current?.blur()
    if (h?.kind === 'tab') return useEye.setState({ active: h.key! })
    const url = h?.url ?? (typed?.trim() ? target(typed, engine).url : tab.url); if (url) onGo(url, newTab)
  }
  const [host, rest] = pretty(tab.url), quiet = typed === null
  return (
    <div className={cx('ey-address', tab.private && 'is-private')} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); if (!typed?.trim() || typed === tab.url) setTyped(null) } }}>
      {isWeb(tab.url) ? <SitePanel tab={tab} /> : <span className="ey-lead">{tab.private ? <EyeOff size={15} aria-label="Private tab" /> : <Search size={15} aria-hidden />}</span>}
      <div className="ey-input">
        <input ref={input} role="combobox" aria-expanded={shown} aria-controls="ey-hints" aria-activedescendant={shown ? `ey-hint-${at}` : undefined} aria-label="Search or enter an address" placeholder={`Search ${ENGINES[engine].name} or enter an address`} spellCheck={false} autoComplete="off" value={typed ?? tab.url}
          onFocus={e => { const el = e.currentTarget; requestAnimationFrame(() => el.select()) }} onChange={e => { setTyped(e.target.value); setOpen(true); setAt(0) }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') { e.preventDefault(); pick(shown ? at : -1, e.altKey) }
            else if (shown && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length) }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (shown) setOpen(false); else { done(); e.currentTarget.blur() } }
          }} />
        {quiet && tab.url && <span className="ey-pretty" aria-hidden><b>{host}</b>{rest}</span>}
      </div>
      {isWeb(tab.url) && !tab.private && <StarButton tab={tab} />}
      {shown && <ul id="ey-hints" role="listbox" aria-label="Suggestions" className="ey-hints">{list.map((h, i) => (
        <li key={h.kind + h.url} id={`ey-hint-${i}`} role="option" aria-selected={i === at} className={cx(i === at && 'is-on')} onPointerMove={() => setAt(i)} onPointerDown={e => { e.preventDefault(); pick(i, e.button === 1) }}>
          {h.kind === 'search' ? <Search size={15} /> : h.kind === 'go' ? <Globe size={15} /> : <SiteIcon url={h.url} />}
          <strong>{h.title}</strong><span>{h.kind === 'search' ? `Search with ${ENGINES[engine].name}` : h.kind === 'go' ? 'Open this address' : pretty(h.url).join('')}</span>
          {h.kind === 'tab' && <em>Switch to tab</em>}{h.kind === 'bookmark' && <Bookmark size={13} aria-label="Bookmark" />}
        </li>))}</ul>}
    </div>
  )
}

function SitePanel({ tab }: { tab: Tab }) {
  const [open, setOpen] = useState(false), [site, setSite] = useState<EyeSite | null>(null), [busy, setBusy] = useState(false)
  const c = connection(tab.security, tab.url), Icon = tab.security === 'local' ? MonitorDot : TONE[c.tone], guard = useStore.getState().guard
  const load = () => { if (tab.id) void guard(() => api.browserSite(tab.id!)).then(s => { if (s) setSite(s) }) }
  useEffect(() => { if (open) { setSite(null); load() } }, [open, tab.id])
  const host = pretty(tab.url)[0]
  const wipe = async (close: () => void) => {
    close(); if (!(await confirm({ title: `Clear data of ${host}?`, body: 'This signs you out of the site and removes what it stored on this PC. It cannot be undone.', action: 'Clear', danger: true }))) return
    setBusy(true); if ((await guard(async () => { await api.browserSiteClear(tab.id!); return true }))) useStore.getState().toast(`Data of ${host} cleared.`); setBusy(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen} label="About this site" className="ey-site" trigger={<button type="button" className={cx('ey-lead', `is-${c.tone}`)} aria-label={`${c.label}. About this site`} title={c.label} disabled={!tab.id}>{busy ? <Spinner size={15} /> : <Icon size={15} />}{(c.tone === 'warn' || c.tone === 'bad') && <span>{c.label}</span>}</button>}>
      {close => <>
        <header><strong>{host}</strong><p className={`is-${c.tone}`}><Icon size={14} />{c.label}</p><p>{c.detail}</p>
          {site?.cert && <p className="ey-cert">Certificate for {site.cert.subject}, issued by {site.cert.issuer}{site.cert.validTo ? `, valid until ${new Date(site.cert.validTo * 1000).toLocaleDateString()}` : ''}.</p>}</header>
        <section><h3>Permissions</h3>{!site ? <Spinner size={14} label="Loading permissions" /> : Object.entries(KIND).map(([k, v]) => {
          const r = site.rules.find(x => x.kind === k), value = r ? (r.allow ? 'yes' : 'no') : 'ask'
          return <div className="ey-perm" key={k}><span>{v.name}</span><Segmented label={v.name} value={value} options={[{ value: 'ask', label: k === 'popups' ? 'Auto' : 'Ask' }, { value: 'yes', label: 'Allow' }, { value: 'no', label: 'Block' }]} onChange={x => void guard(() => api.browserRuleSet(site.origin, k, x === 'ask' ? null : x === 'yes')).then(load)} /></div>
        })}<p>Changes apply the next time the site asks.</p></section>
        <footer><Button size="s" icon={<Trash2 size={14} />} onClick={() => void wipe(close)}>Clear this site's data</Button></footer>
      </>}
    </Popover>
  )
}

export const folderOptions = (l: EyeBookmark[], not?: number) => {
  const out = [{ value: '', label: 'Bookmarks bar' }], walk = (p: number | undefined, d: number) => l.filter(b => !b.url && b.parent === p && b.id !== not).forEach(b => { out.push({ value: String(b.id), label: `${'\u2003'.repeat(d)}${b.title}` }); walk(b.id, d + 1) })
  walk(undefined, 1); return out
}
export const saveBookmark = async (b: EyeBookmark) => { const r = await useStore.getState().guard(() => api.browserBookmarkSave(b)); await refreshBookmarks(); return r }
export const dropBookmark = async (id: number) => { await useStore.getState().guard(() => api.browserBookmarkDelete(id)); await refreshBookmarks() }
function StarButton({ tab }: { tab: Tab }) {
  const marks = useEye(s => s.bookmarks), have = marks.find(b => b.url === tab.url), [open, setOpen] = useState(false), [title, setTitle] = useState('')
  const toggle = async (o: boolean) => { if (!o) return setOpen(false); const b = have ?? (await saveBookmark({ id: 0, title: tab.title, url: tab.url })); if (b) { setTitle(b.title); setOpen(true) } }
  return (
    <Popover open={open && !!have} onOpenChange={o => void toggle(o)} align="end" label="Bookmark" className="ey-star" trigger={<IconButton label={have ? 'Edit bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)'} size="s" active={!!have} data-ey-star><Star size={15} fill={have ? 'currentColor' : 'none'} /></IconButton>}>
      {close => <form onSubmit={e => { e.preventDefault(); if (have) void saveBookmark({ ...have, title }); close() }}>
        <TextField label="Name" value={title} onChange={e => setTitle(e.target.value)} autoFocus />
        <Select label="Folder" value={have?.parent ? String(have.parent) : ''} options={folderOptions(marks)} onChange={v => have && void saveBookmark({ ...have, title, parent: v ? +v : undefined })} />
        <div><Button type="button" variant="ghost" icon={<Trash2 size={14} />} onClick={() => { close(); if (have) void dropBookmark(have.id) }}>Remove</Button><Button type="submit" variant="primary">Done</Button></div>
      </form>}
    </Popover>
  )
}
