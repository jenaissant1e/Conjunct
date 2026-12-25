import './crew.css'
import { useMemo } from 'react'
import { CircleHelp, Square, SquareKanban } from 'lucide-react'
import { openHelper, useHelpers } from '../chat/helpers'
import { useNow } from '../chat/local'
import { count } from '../chat/logic/flavor'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import { Dot } from '../panel/agentState'
import { Button, Empty, IconButton, LogoTile } from '../ui'
import { board, type Card } from './logic'
import { useNows } from './state'

export default function BoardView() {
  const sessions = useStore(s => s.sessions), busy = useStore(s => s.busy), permissions = useStore(s => s.permissions), { by: helpers, asks } = useHelpers(), nows = useNows(s => s.by), at = useNow(true)
  const waits = useMemo(() => new Set([...permissions.map(p => p.sessionId), ...Object.keys(asks).filter(k => asks[k] && !busy[k])]), [permissions, asks, busy]), b = useMemo(() => board(sessions, busy, waits, nows, helpers, Date.now()), [sessions, busy, waits, nows, helpers])
  const total = b.works.reduce((n, c) => n + c.helpers.filter(h => h.state === 'working').length, 0), open = (id: string) => void useStore.getState().openSession(id)
  const models = useStore(s => s.models), name = (p?: string) => p?.split(/[\\/]/).filter(Boolean).pop()
  const card = (c: Card, kind: 'needs' | 'works' | 'done') => { const m = models.find(x => x.key === c.s.modelKey), ask = permissions.find(p => p.sessionId === c.s.id); return <article key={c.s.id} className={`cw-card is-${kind}`}>
    <header>{c.s.brand && <LogoTile brand={c.s.brand} size={30} />}<button type="button" onClick={() => open(c.s.id)}><b>{c.s.title || 'New session'}</b><small>{[m?.name, name(c.s.project)].filter(Boolean).join(' · ')}</small></button>
      {kind === 'works' && busy[c.s.id] && <><time className="ch-num">{c.now ? count(at - c.now.since) : ''}</time><IconButton size="s" label="Stop" onClick={() => void useStore.getState().guard(() => api.turnCancel(c.s.id))}><Square size={11} fill="currentColor" /></IconButton></>}</header>
    {kind === 'needs' ? <p className="cw-ask"><CircleHelp size={14} />{ask ? `Wants to: ${ask.tool.title || ask.tool.input || ask.tool.kind}` : 'Has questions for you'}</p> : kind === 'works' ? <p className="cw-step">{c.now?.step ?? 'Working'}</p> : <p className="cw-last">{c.s.preview}</p>}
    {c.helpers.length > 0 && kind !== 'done' && <ul>{c.helpers.slice(0, 8).map(h => <li key={h.id}><button type="button" title={h.task} onClick={() => void openHelper(c.s.id, h.id)}><Dot h={h} /><span>{h.name}</span><small>{h.step}</small></button></li>)}{c.helpers.length > 8 && <li><small>and {c.helpers.length - 8} more</small></li>}</ul>}
    {kind === 'needs' && <Button size="s" variant="primary" onClick={() => open(c.s.id)}>Answer</Button>}
  </article> }
  const column = (title: string, l: Card[], kind: 'needs' | 'works' | 'done', none: string) => <section className="cw-col" aria-label={title}><h2>{title}<span>{l.length}</span></h2>{l.length ? l.slice(0, 30).map(c => card(c, kind)) : <p className="cw-none">{none}</p>}</section>
  return <div className="tl"><div className="cw"><header className="cw-head"><h1>Agents board</h1><p>{b.works.length || b.needs.length ? `${b.works.length} ${b.works.length === 1 ? 'chat' : 'chats'} at work${total ? ` with ${total} ${total === 1 ? 'agent' : 'agents'}` : ''}${b.needs.length ? `, ${b.needs.length} waiting for you` : ''}` : 'Everything your AIs do right now, from all chats.'}</p></header>
    {!b.works.length && !b.needs.length && !b.done.length ? <Empty icon={<SquareKanban size={22} />} title="Nothing is running" body="Ask an AI for something, then follow it here together with all the others." /> : <div className="cw-cols">{column('Waiting for you', b.needs, 'needs', 'Nobody needs you.')}{column('At work', b.works, 'works', 'Nobody is working.')}{column('Finished today', b.done, 'done', 'Nothing yet.')}</div>}</div></div>
}
