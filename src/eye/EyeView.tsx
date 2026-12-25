import './eye.css'
import { ArrowLeft, ArrowRight, Bookmark, BookPlus, Bot, Camera, CircleAlert, Code, Download, ExternalLink, EyeOff, FileText, History, Maximize, MessageCircleQuestion, Minus, MoreVertical, Plus, Printer, RotateCw, ScrollText, Search, Languages, Layers, Lightbulb, MoonStar, Settings2, Smartphone, Sparkles, Tablet, TextQuote, Undo2, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, type Rect } from '../lib/api'
import { useStore } from '../lib/store'
import { useShell } from '../shell/state'
import { draftKey, setDraft, useLocal } from '../chat/local'
import { mergeAttachments } from '../chat/logic/parts'
import { EYE } from '../code/tabs'
import { toggleTab } from '../panel/state'
import { hostOf, pageDraft } from '../tools/ext'
import { openOutside, pickSave } from '../tools/pick'
import { Button, cx, Dialog, Empty, IconButton, layersOpen, Menu, useOverlayOpen, type MenuItem } from '../ui'
import { Address } from './Address'
import { Bars, stopFind } from './Bars'
import { AskTabs } from './AskTabs'
import { EXPLAIN, fileName, isOwn, isWeb, noteTitle, shortcut, SUMMARY, translate, zoomStep } from './logic'
import { BookmarksBar, OwnPage, Start } from './Pages'
import { act, addTab, attach, away, closeTab, current, focusOn, go, openNew, openOwn, patch, place, reload, reopen, screen, setDark, step, tabOf, useEye, wire, type Device, type Tab } from './store'
import { Tabs } from './Tabs'

const guard = <T,>(f: () => Promise<T>) => useStore.getState().guard(f)
const toChat = () => { const s = useStore.getState(); s.setView(s.session ? 'session' : 'home') }
const LANGUAGE = (() => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(navigator.language.split('-')[0]) ?? 'English' } catch { return 'English' } })()
const WIDTH: Record<Device, number | null> = { off: null, phone: 390, tablet: 820 }

export default function EyeView() {
  const tabs = useEye(s => s.tabs), active = useEye(s => s.active), tab = tabs.find(t => t.key === active) ?? tabs[0], wanted = useStore(s => s.browserUrl), f11 = useEye(s => s.full), files = useEye(s => s.downloads), dark = useEye(s => s.prefs.dark)
  const overlay = useOverlayOpen(), blocked = useStore(s => s.paletteOpen || s.modelPickerOpen), settings = useShell(s => s.settingsOpen), [listing, setListing] = useState(false), hidden = overlay || blocked || settings || listing, full = f11 || (tab.fullscreen && !!tab.id)
  const me = useRef(Symbol('eye')).current, root = useRef<HTMLDivElement>(null), hole = useRef<HTMLDivElement>(null), [busy, setBusy] = useState(false), [several, setSeveral] = useState(false), [shot, setShot] = useState<{ base64: string; title: string; url: string } | null>(null), [cover, setCover] = useState<{ src: string | null } | null>(null)
  const rect = useCallback((): Rect => { const r = hole.current?.getBoundingClientRect(); return r ? { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : { x: 0, y: 0, width: 800, height: 600 } }, [])
  const open = (url: string, newTab = false) => { if (newTab) void openNew(url, { background: true, private: current().private }); else void go(current().key, url, rect()) }

  useEffect(() => void wire(), [])
  useEffect(() => {
    if (!wanted) return
    useStore.setState({ browserUrl: null }); const s = useEye.getState(), have = s.tabs.find(t => t.url === wanted && !t.private), cur = current()
    if (have) useEye.setState({ active: have.key }); else void go(cur.url || cur.private ? addTab() : cur.key, wanted, rect())
  }, [wanted])
  // A tab from last time loads when it is looked at.
  useEffect(() => { if (!tab.id && isWeb(tab.url) && !tab.opening && !tab.error) void go(tab.key, tab.url, rect()) }, [tab.key, tab.id, tab.url, tab.opening, tab.error])

  /* ---------- the page is a window of its own above this one ---------- */
  const showing = useRef({ tab, on: false }); showing.current = { tab, on: !cover && isWeb(tab.url) && !tab.error && tab.crashed !== 'browser' && tab.crashed !== 'page' }
  useLayoutEffect(() => {
    let raf = 0, last = '', lastId: string | null = null, live = true
    screen.owner = me
    const tick = () => {
      if (!live || screen.owner !== me) return
      const { tab: t, on } = showing.current, id = t.id, r = rect(), box = document.querySelector('.sh-toasts')
      if (box?.childElementCount) { const b = box.getBoundingClientRect(); if (b.width && b.left < r.x + r.width && b.right > r.x && b.bottom > r.y && b.top < r.y + r.height) r.height = Math.max(0, Math.floor(b.top) - r.y - 8) }   // a message slides in: end the page above it
      const visible = on && r.width > 40 && r.height > 40, key = `${id}|${visible}|${r.x},${r.y},${r.width},${r.height}`
      if (key !== last) {
        if (lastId && lastId !== id) { const old = useEye.getState().tabs.find(x => x.id === lastId); if (old) away(old) }
        last = key; lastId = id; screen.id = id; if (visible) screen.size = { width: r.width, height: r.height }
        if (id) void place(id, r, visible).catch(() => { last = '' })
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => { live = false; cancelAnimationFrame(raf); if (screen.owner !== me) return; screen.owner = screen.id = null; useEye.getState().tabs.forEach(away) }
  }, [])
  // Menus and dialogs need the space: a still picture takes the page's place, so nothing seems to vanish.
  useLayoutEffect(() => {
    if (!hidden) return setCover(null)
    const s = still.current; setCover({ src: s && s.id === tab.id && s.url === tab.url && Date.now() - s.at < 20_000 ? s.src : null })
  }, [hidden, tab.id])
  // Taking the picture needs a moment, so it is made when the pointer comes to the bar, not when the menu is already due.
  const still = useRef<{ id: string; url: string; at: number; src: string } | null>(null), taking = useRef(false)
  const takeStill = () => {
    const { id, url } = current(); if (!id || !isWeb(url) || hidden || taking.current || (still.current?.id === id && Date.now() - still.current.at < 1500)) return
    taking.current = true; void api.browserShot(id, false, true).then(b => { still.current = { id, url, at: Date.now(), src: `data:image/jpeg;base64,${b}` } }, () => {}).finally(() => { taking.current = false })
  }
  useEffect(() => { void api.browserFullscreen(full).catch(() => {}) }, [full])
  useEffect(() => () => { if (screen.owner && screen.owner !== me) return; useEye.setState({ full: false }); void api.browserFullscreen(false).catch(() => {}) }, [])

  /* ---------- for the AI: always as quoted material, never sent by itself ---------- */
  const read = async (what: 'ask' | 'mark' | 'say', t: Tab = current(), say = '') => {
    if (!t.id) return; setBusy(true); const p = await guard(() => api.browserText(t.id!, what === 'mark')); setBusy(false); if (!p) return
    useStore.getState().draft(say + pageDraft(p)); toChat()
  }
  const keep = async () => {
    const t = current(); if (!t.id) return; const s = useStore.getState(), project = s.space === 'chat' ? '' : s.project?.path ?? ''; setBusy(true)
    const n = await guard(async () => { const p = await api.browserText(t.id!); return api.vaultCreate(project, noteTitle(p.title, p.url), 'Web', `Saved from ${p.url} on ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.${pageDraft(p, 40_000)}\n`) })
    setBusy(false); if (n) s.toast(`Saved to your ${project ? 'project' : 'personal'} Vault: ${n.title}`, 'ok')
  }
  const attachShot = async (s: { base64: string; title: string; url: string }) => {
    const a = await guard(() => api.attachmentPaste(fileName(s.title, s.url, 'png'), s.base64)); if (!a) return
    const st = useStore.getState(), k = draftKey(st.session, st.space); setDraft(k, { attachments: mergeAttachments(useLocal.getState().drafts[k]?.attachments ?? [], [a]) }); setShot(null); toChat()
  }
  const capture = async (whole: boolean) => { const t = current(); if (!t.id) return; setBusy(true); const b = await guard(() => api.browserShot(t.id!, whole)); setBusy(false); if (b) setShot({ base64: b, title: t.title, url: t.url }) }
  const pdf = async () => { const t = current(); if (!t.id) return; const p = await guard(() => pickSave('Save page as PDF', fileName(t.title, t.url, 'pdf'), [{ name: 'PDF', extensions: ['pdf'] }])); if (p && (await guard(async () => { await api.browserPdf(t.id!, p); return true }))) useStore.getState().toast('PDF saved.') }
  const device = (d: Device) => { const t = current(); if (!t.id) return; const v = t.device === d ? 'off' : d; patch(t.key, { device: v }); void guard(() => api.browserDevice(t.id!, v)) }
  const zoom = (z: number) => { const t = current(); if (t.id) { patch(t.key, { zoom: z }); void guard(() => api.browserZoom(t.id!, z)) } }

  /* ---------- keyboard, from this bar and from inside the page ---------- */
  const run = (k: string, fromPage: boolean) => {
    const t = current(), page = !!t.id && isWeb(t.url), bar = () => { if (fromPage) void api.browserAppFocus().catch(() => {}) }
    if (fromPage && (layersOpen() || document.hidden)) return
    switch (k) {
      case 'newTab': bar(); return void addTab()
      case 'newPrivate': bar(); return void addTab({ private: true })
      case 'closeTab': return void closeTab(t.key)
      case 'reopen': return reopen()
      case 'searchTabs': bar(); return useEye.setState({ searching: true, full: false })
      case 'nextTab': return step(1)
      case 'prevTab': return step(-1)
      case 'address': bar(); return focusOn('address')
      case 'reload': return reload(t, rect())
      case 'hardReload': return reload(t, rect(), true)
      case 'find': if (page) { bar(); const f = useEye.getState().find; if (f?.key !== t.key) useEye.setState({ find: { key: t.key, query: f?.query ?? '', index: 0, count: 0 } }); focusOn('find') } return
      case 'bookmark': if (page) { bar(); (document.querySelector('[data-ey-star]') as HTMLElement | null)?.click() } return
      case 'history': return openOwn('eye:history')
      case 'downloads': return openOwn('eye:downloads')
      case 'print': return act(t, 'print')
      case 'devtools': return act(t, 'devTools')
      case 'zoomIn': return page ? zoom(zoomStep(t.zoom, 1)) : undefined
      case 'zoomOut': return page ? zoom(zoomStep(t.zoom, -1)) : undefined
      case 'zoomReset': return page ? zoom(1) : undefined
      case 'back': return act(t, 'back')
      case 'forward': return act(t, 'forward')
      case 'panel': return toggleTab(EYE)   // the app's own shortcut, pressed while the page has the keyboard
      case 'fullscreen': return useEye.setState(s => ({ full: !s.full }))
      case 'escape': if (useEye.getState().find) stopFind(); else if (useEye.getState().full) useEye.setState({ full: false }); else if (t.loading) act(t, 'stop')
    }
  }
  const latest = useRef(run); latest.current = run
  useEffect(() => { attach((k, p) => latest.current(k, p), t => void read('mark', t)); return () => { if (!screen.owner || screen.owner === me) attach(null, null) } }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || layersOpen() || useShell.getState().settingsOpen) return
      // Beside a conversation the chat keeps its own keys; Eye's count while Eye has the keyboard.
      if (useStore.getState().view !== 'browser' && !root.current?.contains(e.target as Node)) return
      const k = e.key === 'Escape' && useEye.getState().full ? 'escape' : shortcut(e); if (!k) return
      e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat || k.startsWith('zoom') || k.endsWith('Tab')) latest.current(k, false)
    }
    addEventListener('keydown', key, true); return () => removeEventListener('keydown', key, true)
  }, [])

  const live = !!tab.id && isWeb(tab.url) && !tab.error, ready = live && !tab.crashed, running = files.filter(d => d.state === 'active').length, width = live ? WIDTH[tab.device] : null
  const ai: MenuItem[] = [
    { label: 'Ask about this page', icon: <MessageCircleQuestion size={15} />, onSelect: () => void read('ask') }, { label: 'Summarise this page', icon: <Sparkles size={15} />, onSelect: () => void read('say', current(), SUMMARY) },
    { label: 'Explain it simply', icon: <Lightbulb size={15} />, onSelect: () => void read('say', current(), EXPLAIN) }, { label: `Translate into ${LANGUAGE}`, icon: <Languages size={15} />, onSelect: () => void read('say', current(), translate(LANGUAGE)) }, 'sep',
    { label: 'Ask about the marked text', icon: <TextQuote size={15} />, onSelect: () => void read('mark') }, { label: 'Send a screenshot', icon: <Camera size={15} />, onSelect: () => { const t = current(); void guard(() => api.browserShot(t.id!, false)).then(b => (b ? attachShot({ base64: b, title: t.title, url: t.url }) : undefined)) } }, 'sep',
    { label: 'Ask about several tabs', icon: <Layers size={15} />, onSelect: () => setSeveral(true) }, { label: 'Save page to Vault', icon: <BookPlus size={15} />, onSelect: () => void keep() },
  ]
  const more: MenuItem[] = [
    { label: 'New tab', icon: <Plus size={15} />, shortcut: 'Ctrl+T', onSelect: () => run('newTab', false) }, { label: 'New private tab', icon: <EyeOff size={15} />, shortcut: 'Ctrl+Shift+N', onSelect: () => run('newPrivate', false) }, { label: 'Reopen closed tab', icon: <Undo2 size={15} />, shortcut: 'Ctrl+Shift+T', onSelect: reopen }, 'sep',
    { label: 'History', icon: <History size={15} />, shortcut: 'Ctrl+H', onSelect: () => openOwn('eye:history') }, { label: 'Bookmarks', icon: <Bookmark size={15} />, onSelect: () => openOwn('eye:bookmarks') }, { label: 'Downloads', icon: <Download size={15} />, shortcut: 'Ctrl+J', onSelect: () => openOwn('eye:downloads') }, 'sep',
    { label: 'Find in page', icon: <Search size={15} />, shortcut: 'Ctrl+F', disabled: !ready, onSelect: () => run('find', false) },
    { label: 'Zoom in', icon: <Plus size={15} />, shortcut: 'Ctrl+=', disabled: !ready, onSelect: () => run('zoomIn', false) }, { label: 'Zoom out', icon: <Minus size={15} />, shortcut: 'Ctrl+-', disabled: !ready, onSelect: () => run('zoomOut', false) }, { label: 'Full screen', icon: <Maximize size={15} />, shortcut: 'F11', onSelect: () => run('fullscreen', false) }, 'sep',
    { label: 'Print', icon: <Printer size={15} />, shortcut: 'Ctrl+P', disabled: !ready, onSelect: () => act(tab, 'print') }, { label: 'Save as PDF', icon: <FileText size={15} />, disabled: !ready, onSelect: () => void pdf() },
    { label: 'Screenshot of what you see', icon: <Camera size={15} />, disabled: !ready, onSelect: () => void capture(false) }, { label: 'Screenshot of the whole page', icon: <ScrollText size={15} />, disabled: !ready, onSelect: () => void capture(true) }, 'sep',
    { label: tab.device === 'phone' ? 'Leave phone view' : 'View as phone', icon: <Smartphone size={15} />, disabled: !ready, onSelect: () => device('phone') }, { label: tab.device === 'tablet' ? 'Leave tablet view' : 'View as tablet', icon: <Tablet size={15} />, disabled: !ready, onSelect: () => device('tablet') },
    { label: dark ? 'Turn off dark websites' : 'Dark websites', icon: <MoonStar size={15} />, onSelect: () => setDark(!dark) },
    { label: 'Developer tools', icon: <Code size={15} />, shortcut: 'F12', disabled: !ready, onSelect: () => act(tab, 'devTools') }, { label: 'Open in your default browser', icon: <ExternalLink size={15} />, disabled: !isWeb(tab.url), onSelect: () => void guard(() => openOutside(tab.url)) }, { label: 'Eye settings', icon: <Settings2 size={15} />, onSelect: () => openOwn('eye:settings') },
  ]
  return (
    <div ref={root} tabIndex={-1} className={cx('ey', full && 'is-full', tab.private && 'is-private')}>
      {!full && <div className="ey-top" onPointerEnter={takeStill} onPointerDownCapture={takeStill}>
        <Tabs onReload={t => { useEye.setState({ active: t.key }); reload(tabOf(t.key) ?? t, rect()) }} />
        <div className="ey-bar-main">
          <IconButton label="Back (Alt+Left)" disabled={!tab.canBack} onClick={() => act(tab, 'back')}><ArrowLeft size={16} /></IconButton>
          <IconButton label="Forward (Alt+Right)" disabled={!tab.canForward} onClick={() => act(tab, 'forward')}><ArrowRight size={16} /></IconButton>
          <IconButton label={tab.loading ? 'Stop' : 'Reload (Ctrl+R)'} disabled={!isWeb(tab.url)} onClick={() => (tab.loading ? act(tab, 'stop') : reload(tab, rect()))}>{tab.loading ? <X size={16} /> : <RotateCw size={15} />}</IconButton>
          <Address tab={tab} onGo={open} onList={setListing} />
          {live && Math.abs(tab.zoom - 1) > .01 && <button type="button" className="ey-zoom" aria-label={`Zoom ${Math.round(tab.zoom * 100)} percent. Reset`} title="Reset zoom" onClick={() => zoom(1)}>{Math.round(tab.zoom * 100)}%</button>}
          {!!files.length && <IconButton label={running ? `Downloads, ${running} running` : 'Downloads (Ctrl+J)'} active={!!running} onClick={() => openOwn('eye:downloads')}><Download size={16} /></IconButton>}
          <Menu align="end" label="AI" items={ai.map(i => (i === 'sep' ? i : { ...i, disabled: !ready || tab.loading }))} trigger={<Button icon={<Bot size={15} />} loading={busy} aria-label="Ask AI"><span className="ey-asklabel">Ask AI</span></Button>} />
          <Menu align="end" label="Eye menu" items={more} trigger={<IconButton label="More"><MoreVertical size={16} /></IconButton>} />
        </div>
        <BookmarksBar onGo={open} />
      </div>}
      <Bars tab={tab} onReload={() => reload(tab, rect())} />
      <div className="ey-stage"><div className={cx('ey-hole', !!width && 'is-device')} ref={hole} style={width ? { width } : undefined}>
        {tab.error ? <Empty icon={<CircleAlert size={22} />} title="This page couldn't be opened" body={tab.error} action={<Button onClick={() => void go(tab.key, tab.url, rect())}>Try again</Button>} />
          : !tab.url ? <Start key={tab.key} tab={tab} onGo={open} /> : isOwn(tab.url) ? <OwnPage url={tab.url} onGo={(u, n) => (n ? open(u, true) : addTabWith(u))} />
          : tab.crashed === 'page' || tab.crashed === 'browser' ? <Empty icon={<CircleAlert size={22} />} title="This page stopped working" body={hostOf(tab.url)} action={<Button onClick={() => reload(tab, rect())}>Reload</Button>} />
          : cover?.src && hidden ? <img className="ey-cover" src={cover.src} alt="" /> : null}
      </div></div>
      <AskTabs open={several} onClose={() => setSeveral(false)} onDraft={toChat} />
      <Dialog open={!!shot} onClose={() => setShot(null)} title="Screenshot" width={620} footer={shot && <><Button variant="ghost" onClick={() => void guard(async () => { await copyPng(shot.base64); useStore.getState().toast('Screenshot copied.') })}>Copy</Button><Button onClick={() => void guard(async () => { const p = await pickSave('Save screenshot', fileName(shot.title, shot.url, 'png'), [{ name: 'PNG picture', extensions: ['png'] }]); if (p) { await api.browserShotSave(p, shot.base64); setShot(null); useStore.getState().toast('Screenshot saved.') } })}>Save</Button><Button variant="primary" onClick={() => void attachShot(shot)}>Attach to chat</Button></>}>
        {shot && <div className="ey-shot"><img src={`data:image/png;base64,${shot.base64}`} alt={`Screenshot of ${shot.title || shot.url}`} /></div>}
      </Dialog>
    </div>
  )
}
/** From Eye's own pages a link opens beside them, so the list stays where it was. */
const addTabWith = (url: string) => void openNew(url)
async function copyPng(b64: string) { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([u], { type: 'image/png' }) })]) }
