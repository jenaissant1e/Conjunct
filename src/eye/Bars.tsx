import { Bot, ChevronDown, ChevronUp, CircleAlert, Info, MessageSquare, PanelTopOpen, Search, ShieldAlert, ShieldQuestion, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { EyeAsk } from '../lib/types'
import { Button, cx, IconButton } from '../ui'
import { KIND, pretty } from './logic'
import { act, answer, closeTab, download, openNew, useEye, type Tab } from './store'

/** Everything a page wants to say sits above it, never over it: the page is a window of its own. */
const Bar = ({ icon, tone, children, actions, label }: { icon: ReactNode; tone?: 'warn' | 'bad' | 'ai'; children: ReactNode; actions?: ReactNode; label: string }) => (
  <div className={cx('ey-bar', tone && `is-${tone}`)} role="group" aria-label={label}><span className="ey-bar-i">{icon}</span><div className="ey-bar-t">{children}</div><div className="ey-bar-a">{actions}</div></div>
)
const site = (o: string) => pretty(o)[0] || 'This page'

function AskBar({ a }: { a: EyeAsk }) {
  const [text, setText] = useState(a.text), [mute, setMute] = useState(false), box = useRef<HTMLDivElement>(null), page = a.kind !== 'permission'
  useEffect(() => { void api.browserAppFocus().catch(() => {}); (box.current?.querySelector('input[type=text], .ey-bar-a button:last-child') as HTMLElement | null)?.focus() }, [a.id])
  const say = (allow: boolean, remember = false) => answer(a, { allow, remember, text: a.kind === 'prompt' ? text : undefined, mute })
  if (!page) return (
    <div ref={box} role="alertdialog" aria-label="Permission"><Bar label="Permission" icon={<ShieldQuestion size={17} />} actions={<>
      <Button size="s" variant="ghost" onClick={() => say(false, true)}>Block</Button><Button size="s" variant="ghost" onClick={() => say(true, true)}>Always allow</Button><Button size="s" onClick={() => say(true)}>Allow once</Button><Button size="s" onClick={() => say(false)}>Not now</Button></>}>
      <strong>{site(a.origin)}</strong> wants to {KIND[a.what]?.ask ?? a.what}.</Bar></div>
  )
  return (
    <div ref={box} role="alertdialog" aria-label="Message from the page" onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); say(a.kind === 'alert') } }}>
      <Bar label="Message from the page" icon={<MessageSquare size={17} />} actions={<>{a.kind !== 'alert' && <Button size="s" variant="ghost" onClick={() => say(false)}>{a.kind === 'leave' ? 'Stay' : 'Cancel'}</Button>}<Button size="s" variant="primary" onClick={() => say(true)}>{a.kind === 'leave' ? 'Leave page' : 'OK'}</Button></>}>
        <strong>{a.kind === 'leave' ? `Leave ${site(a.origin)}?` : `${site(a.origin)} says`}</strong>
        <p className="selectable">{a.kind === 'leave' ? 'What you entered may not be saved.' : a.message}</p>
        {a.kind === 'prompt' && <input type="text" className="ey-field" aria-label="Your answer" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') say(true) }} />}
        {a.repeated && <label className="ey-check"><input type="checkbox" checked={mute} onChange={e => setMute(e.target.checked)} />Don't let this page show more messages</label>}
      </Bar>
    </div>
  )
}

function FindBar({ tab }: { tab: Tab }) {
  const f = useEye(s => s.find)!, focus = useEye(s => s.focus), input = useRef<HTMLInputElement>(null), guard = useStore.getState().guard
  useEffect(() => { input.current?.focus(); input.current?.select() }, [focus])
  useEffect(() => { const t = setTimeout(() => { if (tab.id) void guard(() => api.browserFind(tab.id!, f.query || null)) }, 120); return () => clearTimeout(t) }, [f.query, tab.id, tab.url])
  const go = (d: 'next' | 'previous') => { if (tab.id && f.count) void guard(() => api.browserFind(tab.id!, f.query, d)) }
  return (
    <div className="ey-find" role="search" aria-label="Find in page">
      <Search size={15} aria-hidden /><input ref={input} aria-label="Find in page" placeholder="Find in page" value={f.query} spellCheck={false} onChange={e => useEye.setState({ find: { ...f, query: e.target.value } })}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? 'previous' : 'next') } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopFind() } }} />
      <span role="status">{f.query ? (f.count ? `${f.index} of ${f.count}` : 'No results') : ''}</span>
      <IconButton size="s" label="Previous (Shift+Enter)" disabled={!f.count} onClick={() => go('previous')}><ChevronUp size={15} /></IconButton><IconButton size="s" label="Next (Enter)" disabled={!f.count} onClick={() => go('next')}><ChevronDown size={15} /></IconButton>
      <IconButton size="s" label="Close" onClick={stopFind}><X size={15} /></IconButton>
    </div>
  )
}
export function stopFind() {
  const { find, tabs } = useEye.getState(), t = tabs.find(x => x.key === find?.key); useEye.setState({ find: null })
  if (t?.id) { void api.browserFind(t.id, null).catch(() => {}); act(t, 'focus') }
}

export function Bars({ tab, onReload }: { tab: Tab; onReload: () => void }) {
  const ask = useEye(s => s.asks.find(a => a.tab === tab.id)), popups = useEye(s => s.popups), notice = useEye(s => s.notices.find(x => x.tab === tab.id)), files = useEye(s => s.downloads), finding = useEye(s => s.find?.key === tab.key)
  const mine = popups.filter(p => p.tab === tab.id), risky = files.find(d => d.state === 'ask'), held = files.find(d => d.held && d.tab === tab.id), p = mine[mine.length - 1], drop = () => useEye.setState(s => ({ popups: s.popups.filter(x => x.tab !== tab.id) }))
  if (!tab.id && !risky) return null
  return (
    <div className="ey-bars">
      {tab.ai && <Bar tone="ai" label="An AI is using this tab" icon={<Bot size={17} />} actions={<Button size="s" variant="danger" onClick={() => void useStore.getState().guard(() => api.browserAiStop(tab.id!))}>Stop</Button>}><strong>An AI is using this tab.</strong> {tab.ai}</Bar>}
      {tab.crashed && <Bar tone="bad" label="Page problem" icon={<CircleAlert size={17} />} actions={<><Button size="s" variant="ghost" onClick={() => void closeTab(tab.key)}>Close tab</Button><Button size="s" onClick={onReload}>Reload</Button></>}>{tab.crashed === 'stuck' ? <><strong>This page isn't responding.</strong> Wait a little, or reload it.</> : tab.crashed === 'browser' ? <><strong>The browser part stopped.</strong> Reload to start this page again.</> : <><strong>This page stopped working.</strong> Reload to try again.</>}</Bar>}
      {ask && <AskBar key={ask.id} a={ask} />}
      {risky && <Bar tone="warn" label="Risky download" icon={<ShieldAlert size={17} />} actions={<><Button size="s" variant="ghost" onClick={() => void download(risky, 'keep')}>Keep</Button><Button size="s" variant="primary" onClick={() => void download(risky, 'discard')}>Discard</Button></>}><strong>{risky.name}</strong> from {site(risky.url)} is a program or script. It can change this PC. Keep it only if you trust where it came from.</Bar>}
      {held && <Bar tone="warn" label="Download held" icon={<ShieldAlert size={17} />} actions={<><Button size="s" variant="ghost" onClick={() => void download(held, 'review')}>Review</Button><Button size="s" variant="primary" onClick={() => void download(held, 'cancel')}>Discard</Button></>}>The browser's safety check is holding <strong>{held.name}</strong>. Review shows why.</Bar>}
      {p && <Bar label="Pop-up blocked" icon={<PanelTopOpen size={17} />} actions={<><Button size="s" variant="ghost" onClick={() => { drop(); void useStore.getState().guard(() => api.browserRuleSet(p.origin, 'popups', true)) }}>Always allow here</Button><Button size="s" onClick={() => { drop(); void openNew(p.url, { private: tab.private, after: tab.id }) }}>Open</Button><IconButton size="s" label="Dismiss" onClick={drop}><X size={15} /></IconButton></>}>{mine.length === 1 ? 'Pop-up blocked' : `${mine.length} pop-ups blocked`}: <span className="ey-dim">{pretty(p.url).join('')}</span></Bar>}
      {notice && <Bar label="Notice" icon={<Info size={17} />} actions={<IconButton size="s" label="Dismiss" onClick={() => useEye.setState(s => ({ notices: s.notices.filter(x => x.n !== notice.n) }))}><X size={15} /></IconButton>}>{notice.text}</Bar>}
      {finding && tab.id && <FindBar tab={tab} />}
    </div>
  )
}
