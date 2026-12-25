import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowLeft, FileDiff, Maximize2, Minimize2, MoreHorizontal, PanelLeft, PanelRight, Shapes, X } from 'lucide-react'
import { useStore } from '../lib/store'
import { Button, contextMenu, cx, IconButton, Menu, type MenuItem } from '../ui'
import { useArtifacts } from '../chat/local'
import { FileIcon } from '../code/FilesPanel'
import * as T from '../code/tabs'
import { reveal, useWs } from '../code/ws'
import { iconOf } from './entries'
import { PlusMenu } from './PlusMenu'
import { useRunningCount } from './running'
import { closePanel, setMax, usePanel } from './state'

export function TabStrip({ root, open, active, close, more, canBeside }: { root: string | null; open: string[]; active: string | null; close: (ids: string[]) => void; more: MenuItem[]; canBeside: boolean }) {
  const names = T.tabLabels(open), list = useRef<HTMLDivElement>(null), flags = useWs(s => s.flags), arts = useArtifacts(s => s.list), running = useRunningCount(), { narrow, max, beside } = usePanel()
  // The tab in front stays in view, also when the strip gets narrower.
  useEffect(() => { const el = list.current!, look = () => el.querySelector('.pn-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), ro = new ResizeObserver(look); look(); ro.observe(el); return () => ro.disconnect() }, [active, open.length])
  const go = (t: string) => useStore.getState().openFile(t)
  const icon = (t: string, p: T.Tab, name: string): ReactNode => { if (p.kind === 'file') return <FileIcon name={name} size={14} />; const I = p.kind === 'artifact' ? Shapes : p.kind === 'diff' || p.kind === 'review' ? FileDiff : iconOf(t) ?? Shapes; return <I size={14} aria-hidden /> }
  return (
    <header className="pn-bar">
      {narrow && <Button size="s" variant="ghost" icon={<ArrowLeft size={14} />} onClick={closePanel}>Conversation</Button>}
      <div ref={list} className="pn-tabs" role="tablist" aria-label="Open tabs" onWheel={e => { if (e.deltaY && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY }} onKeyDown={e => {
        const i = active ? open.indexOf(active) : -1, next = e.key === 'ArrowRight' ? open[i + 1] : e.key === 'ArrowLeft' ? open[i - 1] : e.key === 'Home' ? open[0] : e.key === 'End' ? open[open.length - 1] : undefined
        if (e.key === 'Delete' && active) { e.preventDefault(); close([active]) }
        if (next) { e.preventDefault(); go(next); requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()) }
      }}>
        {open.map((t, i) => {
          const p = T.parseTab(t), dirty = !!flags[T.norm(t)]?.dirty, here = t === active, name = p.kind === 'artifact' ? arts.find(a => a.id === p.id)?.title ?? names[i].name : names[i].name
          return (
            <div key={t} className={cx('pn-tab', here && 'is-active', dirty && 'is-dirty')} title={p.kind === 'file' ? T.rel(root ?? '', t) : p.kind === 'diff' ? p.rel : undefined} onAuxClick={e => { if (e.button === 1) { e.preventDefault(); close([t]) } }} onMouseDown={e => { if (e.button === 1) e.preventDefault() }}
              onContextMenu={e => contextMenu(e, [{ label: 'Close', shortcut: 'Ctrl+W', onSelect: () => close([t]) }, { label: 'Close others', disabled: open.length < 2, onSelect: () => close(open.filter(x => x !== t)) }, { label: 'Close all', onSelect: () => close([...open]) }, ...(p.kind === 'file' ? ['sep' as const, { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(T.win(t)) }, { label: 'Show in File Explorer', onSelect: () => void reveal(t) }] : [])])}>
              <button type="button" role="tab" aria-selected={here} tabIndex={here ? 0 : -1} onClick={() => go(t)}>
                <span className="pn-ico">{icon(t, p, name)}</span><span className="pn-name">{name}</span>{names[i].hint && <span className="pn-hint">{names[i].hint}</span>}{p.kind === 'running' && running > 0 && <span className="pn-count" aria-label={`${running} running`}>{running}</span>}{dirty && <span className="sr-only">, not saved</span>}
              </button>
              <button type="button" className="pn-x" tabIndex={-1} aria-label={`Close ${name}`} onClick={() => close([t])}><i className="pn-dot" /><X size={13} /></button>
            </div>
          )
        })}
      </div>
      <PlusMenu />
      <span className="pn-gap" />
      {canBeside && <IconButton label={beside ? 'Hide the file list' : 'Show the file list'} size="s" aria-pressed={beside} onClick={() => usePanel.setState({ beside: !beside })}><PanelLeft size={15} /></IconButton>}
      {more.length > 0 && <Menu align="end" label="More" items={more} trigger={<IconButton label="More" size="s"><MoreHorizontal size={15} /></IconButton>} />}
      {!narrow && <IconButton label={max ? 'Show the conversation again' : 'Maximise the panel'} size="s" onClick={() => setMax(!max)}>{max ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</IconButton>}
      <IconButton label="Close the side panel" tip="left" aria-expanded onClick={closePanel}><PanelRight size={17} /></IconButton>
    </header>
  )
}
