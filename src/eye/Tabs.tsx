import { Reorder } from 'motion/react'
import { CircleAlert, Copy, ExternalLink, MessageCircleMore, Moon, Pin, PinOff, Plus, RotateCw, Undo2, Volume2, VolumeX, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useStore } from '../lib/store'
import { contextMenu, cx, IconButton, Spinner } from '../ui'
import { hostOf } from '../tools/ext'
import { openOutside } from '../tools/pick'
import { isOwn, isWeb, OWN, pinsFirst } from './logic'
import { TabIcon } from './parts'
import { TabSearch } from './TabSearch'
import { addTab, closeTab, duplicate, mute, pin, reopen, useEye, type Tab } from './store'

export const tabName = (t: Tab) => (isOwn(t.url) ? OWN[t.url] : t.title || (isWeb(t.url) ? hostOf(t.url) : t.private ? 'Private tab' : 'New tab'))
export function Tabs({ onReload }: { onReload: (t: Tab) => void }) {
  const tabs = useEye(s => s.tabs), active = useEye(s => s.active), asks = useEye(s => s.asks), closed = useEye(s => s.closed.length), strip = useRef<HTMLDivElement>(null)
  useEffect(() => { strip.current?.querySelector('.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active, tabs.length])
  const menu = (e: React.MouseEvent, t: Tab) => {
    const others = tabs.filter(x => x.key !== t.key && !x.pinned), right = tabs.slice(tabs.indexOf(t) + 1).filter(x => !x.pinned), all = async (l: Tab[]) => { for (const x of l) await closeTab(x.key) }
    contextMenu(e, [
      { label: 'Reload', icon: <RotateCw size={15} />, disabled: !isWeb(t.url), onSelect: () => onReload(t) },
      { label: 'Duplicate', icon: <Copy size={15} />, disabled: !t.url, onSelect: () => duplicate(t) },
      { label: t.pinned ? 'Unpin' : 'Pin', icon: t.pinned ? <PinOff size={15} /> : <Pin size={15} />, disabled: t.private, onSelect: () => pin(t) },
      { label: t.muted ? 'Unmute' : 'Mute', icon: t.muted ? <Volume2 size={15} /> : <VolumeX size={15} />, disabled: !isWeb(t.url), onSelect: () => mute(t) },
      { label: 'Open in your default browser', icon: <ExternalLink size={15} />, disabled: !isWeb(t.url), onSelect: () => void useStore.getState().guard(() => openOutside(t.url)) }, 'sep',
      { label: 'Reopen closed tab', icon: <Undo2 size={15} />, shortcut: 'Ctrl+Shift+T', disabled: !closed, onSelect: reopen },
      { label: 'Close tabs to the right', disabled: !right.length, onSelect: () => void all(right) }, { label: 'Close other tabs', disabled: !others.length, onSelect: () => void all(others) },
      { label: 'Close', icon: <X size={15} />, shortcut: 'Ctrl+W', onSelect: () => void closeTab(t.key) },
    ])
  }
  return (
    <div className="ey-tabs">
      <Reorder.Group ref={strip} as="div" axis="x" values={tabs.map(t => t.key)} onReorder={(l: number[]) => useEye.setState(s => ({ tabs: pinsFirst([...s.tabs].sort((a, b) => l.indexOf(a.key) - l.indexOf(b.key))) }))} className="ey-strip" role="tablist" aria-label="Eye tabs" layoutScroll>
        {tabs.map(t => {
          const on = t.key === active, name = tabName(t), waits = !!t.id && asks.some(a => a.tab === t.id)
          return (
            <Reorder.Item key={t.key} value={t.key} as="div" dragElastic={0} dragMomentum={false} transition={{ duration: .16 }} className={cx('ey-tab', on && 'is-on', t.pinned && 'is-pinned', t.private && 'is-private', !t.id && isWeb(t.url) && !on && 'is-cold')}
              onContextMenu={(e: React.MouseEvent) => menu(e, t)} onMouseDown={(e: React.MouseEvent) => { if (e.button === 1) e.preventDefault() }} onAuxClick={(e: React.MouseEvent) => { if (e.button === 1) void closeTab(t.key) }}>
              <button type="button" role="tab" aria-selected={on} title={name} aria-label={`${name}${t.pinned ? ', pinned' : ''}${t.private ? ', private' : ''}${waits ? ', waiting for your answer' : ''}`} onPointerDown={e => { if (e.button === 0) useEye.setState({ active: t.key }) }} onClick={() => useEye.setState({ active: t.key })}>
                {waits && !on ? <MessageCircleMore size={15} className="ey-waits" /> : t.crashed ? <CircleAlert size={15} /> : t.loading ? <Spinner size={14} /> : <TabIcon t={t} />}
                {!t.pinned && <span>{name}</span>}
              </button>
              {(t.audio || t.muted) && <button type="button" className="ey-tab-b ey-sound" aria-label={t.muted ? `Unmute ${name}` : `Mute ${name}`} title={t.muted ? 'Unmute' : 'Playing sound. Click to mute'} onClick={() => mute(t)}>{t.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}</button>}
              {t.asleep && !on && !t.pinned && <span className="ey-asleep" title="Asleep to save memory"><Moon size={12} aria-label="Asleep" /></span>}
              {!t.pinned && <button type="button" className="ey-tab-b ey-x" aria-label={`Close ${name}`} onClick={() => void closeTab(t.key)}><X size={13} /></button>}
            </Reorder.Item>
          )
        })}
      </Reorder.Group>
      <IconButton label="New tab (Ctrl+T)" size="s" onClick={() => addTab()} onContextMenu={e => contextMenu(e, [{ label: 'New tab', shortcut: 'Ctrl+T', onSelect: () => addTab() }, { label: 'New private tab', shortcut: 'Ctrl+Shift+N', onSelect: () => addTab({ private: true }) }, { label: 'Reopen closed tab', shortcut: 'Ctrl+Shift+T', disabled: !closed, onSelect: reopen }])}><Plus size={16} /></IconButton>
      <TabSearch />
    </div>
  )
}
