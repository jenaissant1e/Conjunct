import '../code/code.css'
import { Activity, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { FolderDown } from 'lucide-react'
import { useStore } from '../lib/store'
import type { Space } from '../lib/types'
import { Button, cx, Dialog, layersOpen, Spinner, type MenuItem } from '../ui'
import { ErrorBoundary } from '../shell/ErrorBoundary'
import * as L from '../code/tabs'
import { ask, reveal, useRoot, useWs } from '../code/ws'
import { Launcher } from './PlusMenu'
import { closePanel, isShown, shutTab, usePanel } from './state'
import { TabStrip } from './TabStrip'

const Editor = lazy(() => import('../code/Editor')), DiffView = lazy(() => import('../code/DiffView')), TerminalPanel = lazy(() => import('../code/Terminal')), Preview = lazy(() => import('../code/Preview')), ReviewChanges = lazy(() => import('../code/ReviewChanges')), FilesTab = lazy(() => import('./FilesTab')), ChangesPanel = lazy(() => import('../code/ChangesPanel')), Tasks = lazy(() => import('../code/Tasks'))
const SideChat = lazy(() => import('./SideChat')), Running = lazy(() => import('./RunningTasks')), Agents = lazy(() => import('./Agents')), ArtifactList = lazy(() => import('./ArtifactList')), ArtifactPanel = lazy(() => import('../chat/ArtifactPanel')), BrowserView = lazy(() => import('../tools/BrowserView'))
const docs = () => import('../code/docs')
const wait = <div className="pn-wait"><Spinner label="Opening" /></div>
const ROOM = 620

/** Chat and Code each keep their own tabs, alive while the other is on screen. */
export default function Panel() {
  const space = useStore(s => s.space), shown = useStore(isShown), [seen, setSeen] = useState({ chat: false, code: false })
  if (shown && !seen[space]) setSeen({ ...seen, [space]: true })
  return <>{(['chat', 'code'] as const).map(k => seen[k] && <Activity key={k} mode={space === k ? 'visible' : 'hidden'}><Stage space={k} shown={shown && space === k} /></Activity>)}</>
}

function Content({ id, close, wide }: { id: string; close: () => void; wide: boolean }) {
  const t = L.parseTab(id)
  switch (t.kind) {
    case 'changes': return <section className="cd-side" aria-label="Changes"><ChangesPanel /></section>
    case 'terminal': return <TerminalPanel />
    case 'board': return <Tasks wide={wide} />
    case 'preview': return <Preview />
    case 'diff': return <DiffView rel={t.rel} staged={t.staged} />
    case 'review': return <ReviewChanges checkpointId={t.id} onClose={close} />
    case 'side': return <SideChat />
    case 'running': return <Running />
    case 'agents': return <Agents />
    case 'artifacts': return <ArtifactList />
    case 'artifact': return <ArtifactPanel id={t.id} onClose={close} />
    default: return null
  }
}
/** The page is a native window above this one, so it is mounted only while it is really in front, and hidden while things move. */
function Eye() { const moving = usePanel(p => p.moving); return <div className={cx('pn-fill', moving && 'pn-gone')}><Suspense fallback={wait}><BrowserView /></Suspense></div> }

function Stage({ space, shown }: { space: Space; shown: boolean }) {
  const code = space === 'code', folder = useRoot(), root = code ? folder : null, open = useStore(s => (code ? s.openFiles : s.chatTabs)), active = useStore(s => (code ? s.activeFile : s.chatTab)), beside = usePanel(p => p.beside), dropping = usePanel(p => p.dropping), narrow = usePanel(p => p.narrow)
  const [closing, setClosing] = useState<string[]>([]), [visited, setVisited] = useState<string[]>([]), [width, setWidth] = useState(0), box = useRef<HTMLDivElement>(null)
  if (active && !visited.includes(active)) setVisited([...visited.filter(t => open.includes(t)), active])
  useEffect(() => { const el = box.current!, ro = new ResizeObserver(() => { if (el.clientWidth) setWidth(el.clientWidth) }); ro.observe(el); return () => ro.disconnect() }, [])

  // One tab per real file, whatever way the path was written.
  useEffect(() => { if (!root) return; const c = L.canonTabs(root, open, active); if (c.active !== active || c.tabs.length !== open.length || c.tabs.some((t, i) => t !== open[i])) useStore.setState({ openFiles: c.tabs, activeFile: c.active }) }, [open, active, root])
  // Diff tabs belong to the folder they were opened from.
  const was = useRef(root)
  useEffect(() => { if (!code || was.current === root) return; was.current = root; for (const t of useStore.getState().openFiles) if (L.parseTab(t).kind === 'diff') useStore.getState().closeFile(t) }, [root])

  const close = useCallback((ids: string[]) => {
    const st = useStore.getState(), dirty = ids.filter(t => useWs.getState().flags[L.norm(t)]?.dirty)
    ids.filter(t => !dirty.includes(t)).forEach(shutTab)
    if (dirty.length) { st.openFile(dirty[0]); setClosing(dirty) }
  }, [])
  const finish = async (keep: boolean) => {
    const [t, ...rest] = closing, d = await docs()
    if (keep && !(await d.saveDoc(t))) return setClosing([])
    d.drop(t, true); shutTab(t)
    if (rest.length) useStore.getState().openFile(rest[0])
    setClosing(rest)
  }
  useEffect(() => {
    if (!shown) return
    const key = (e: KeyboardEvent) => {
      if (layersOpen()) return
      const at = e.target as Element, mine = !!at.closest?.('.pn-panel')
      if (e.key === 'Escape' && narrow && mine && !e.defaultPrevented && !at.closest('.cm-editor, .xterm, input, textarea')) { e.preventDefault(); return closePanel() }
      if (!e.ctrlKey || e.altKey || !active || e.defaultPrevented) return
      if (e.code === 'KeyW' && !e.shiftKey) { e.preventDefault(); close([active]) }
      else if (e.key === 'Tab' && open.length > 1) { e.preventDefault(); useStore.getState().openFile(open[(open.indexOf(active) + (e.shiftKey ? -1 : 1) + open.length) % open.length]) }
      else if (e.code === 'KeyS' && !e.shiftKey && code) { e.preventDefault(); void docs().then(d => d.saveCurrent()) }
    }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [close, shown, open, active, narrow])

  const kind = active ? L.parseTab(active).kind : null, isFile = kind === 'file', anyFile = open.some(t => L.parseTab(t).kind === 'file')
  const canBeside = !!root && width >= ROOM && (isFile || kind === 'diff'), tree = kind === 'files' || (canBeside && beside), [treeUsed, setTreeUsed] = useState(false)
  if (tree && !treeUsed) setTreeUsed(true)
  const more: MenuItem[] = isFile ? [
    { label: 'Find in this file', shortcut: 'Ctrl+F', onSelect: () => void docs().then(d => d.find()) }, { label: 'Go to line', shortcut: 'Ctrl+Alt+G', onSelect: () => void docs().then(d => d.goToLine()) },
    { label: 'Wrap long lines', shortcut: 'Alt+Z', onSelect: () => void docs().then(d => d.toggleWrap()) }, 'sep',
    { label: 'Ask about this file', onSelect: () => ask(`About \`${L.rel(root ?? '', active!)}\`: `) }, { label: 'Show in File Explorer', onSelect: () => void reveal(active!) },
  ] : []
  return (
    // cd-files: files dropped here open in the project instead of being attached to the message.
    <div className={cx('pn-stage cd-root', code && 'cd-files')}>
      <TabStrip root={root} open={open} active={active} close={close} more={more} canBeside={canBeside} />
      <div className="pn-body" ref={box}>
        {root && treeUsed && <Activity mode={tree ? 'visible' : 'hidden'}><div className={cx('pn-tree', kind !== 'files' && 'is-beside')}><Suspense fallback={wait}><FilesTab key={root} /></Suspense></div></Activity>}
        <div className={cx('pn-pane', kind === 'files' && 'pn-off')}>
          {anyFile && root && <div className={cx('pn-fill', !isFile && 'pn-off')}><ErrorBoundary what="This file"><Suspense fallback={isFile ? wait : null}><Editor path={isFile ? active : null} onClose={p => close([p])} /></Suspense></ErrorBoundary></div>}
          {open.map(t => {
            const k = L.parseTab(t).kind, here = t === active
            if (k === 'file' || k === 'files' || !visited.includes(t) || (!root && !L.inChat(t))) return null
            if (k === 'eye') return here && shown && <ErrorBoundary key={t} what="Eye"><Eye /></ErrorBoundary>
            return <Activity key={t} mode={here ? 'visible' : 'hidden'}><div className="pn-fill"><ErrorBoundary what="This tab"><Suspense fallback={wait}><Content id={t} wide={width >= ROOM} close={() => close([t])} /></Suspense></ErrorBoundary></div></Activity>
          })}
          {!open.length && <Launcher />}
        </div>
      </div>
      {code && dropping && <div className="cd-dropnote"><FolderDown size={18} />Drop a folder to open it as a project</div>}
      <Dialog open={closing.length > 0} onClose={() => setClosing([])} title={`Save ${closing[0] ? L.base(closing[0]) : ''}?`} width={420} footer={<><Button variant="ghost" onClick={() => setClosing([])}>Cancel</Button><Button variant="soft" onClick={() => void finish(false)}>Do not save</Button><Button variant="primary" data-autofocus onClick={() => void finish(true)}>Save</Button></>}>
        <p className="ui-dialog-text">You edited this file. Without saving, those edits are lost.</p>
      </Dialog>
    </div>
  )
}
