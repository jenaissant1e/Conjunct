import '../chat/chat.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Bot } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Message } from '../lib/types'
import { cx, Empty, Spinner } from '../ui'
import { AssistantBody } from '../chat/MessageView'
import { useHelpers, useHelpersOf } from '../chat/helpers'
import { ACTIVE, toolHelperLog } from '../chat/logic/steps'
import { Dot, STATE } from './agentState'

/** The agents of the open conversation, and what one of them thinks, says and does. */
export default function Agents() {
  const session = useStore(s => s.session), all = useHelpersOf(session?.id), shown = useHelpers(s => (s.shown?.session === session?.id ? s.shown?.id : undefined)), h = all.find(x => x.id === shown) ?? all.find(ACTIVE) ?? all[0]
  const [log, setLog] = useState<Message | null>(null), [err, setErr] = useState(''), box = useRef<HTMLDivElement>(null), stuck = useRef(true), own = h?.id.startsWith('tool:')
  useEffect(() => { setLog(null); setErr(''); stuck.current = true }, [h?.id])
  useEffect(() => {
    if (!h || !session || own) return
    let live = true; api.helperLog(session.id, h.id).then(m => { if (live) { setLog(m); setErr('') } }, e => { if (live) setErr(String(e)) })
    return () => { live = false }
  }, [h?.id, h?.updatedAt, h?.state, session?.id])
  const m = own && session && h ? toolHelperLog(session.messages, h.id) : log
  useLayoutEffect(() => { if (stuck.current && box.current) box.current.scrollTop = box.current.scrollHeight }, [m])
  if (!h || !session) return <Empty icon={<Bot size={20} />} title="No agents here yet" body="When an AI starts agents of its own, such as a swarm in Antigravity, you can follow each one here." />
  const busy = all.filter(ACTIVE).length
  return (
    <section className="pn-agents" aria-label="Agents">
      <header><b>{all.length} {all.length === 1 ? 'agent' : 'agents'}</b><span>{busy ? `${busy} at work` : 'All finished'}</span></header>
      <ul>{all.map(x => <li key={x.id}><button type="button" className={cx('pn-agent', x.id === h.id && 'is-on')} aria-pressed={x.id === h.id} onClick={() => useHelpers.setState({ shown: { session: session.id, id: x.id } })}><Dot h={x} /><span><b>{x.name}</b><small>{x.state === 'working' ? x.step || STATE.working : STATE[x.state]}</small></span></button></li>)}</ul>
      <div className="pn-agent-log" ref={box} onScroll={e => { const b = e.currentTarget; stuck.current = b.scrollHeight - b.scrollTop - b.clientHeight < 60 }}>
        <div className="pn-agent-head"><h3>{h.name}</h3>{h.task && <p>{h.task}</p>}<small>{[STATE[h.state], h.model].filter(Boolean).join(' · ')}</small></div>
        {err ? <p className="ch-dim" role="alert">{err}</p> : !m ? <Spinner size={16} label="Loading" /> : m.parts.length ? <div className="ch-body"><AssistantBody m={m.modelKey ? m : { ...m, modelKey: session.modelKey }} live={h.state === 'working'} /></div> : <p className="ch-dim">It has not done anything yet.</p>}
      </div>
    </section>
  )
}
