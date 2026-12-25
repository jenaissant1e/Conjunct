import { useState } from 'react'
import { ChevronRight, CircleCheck, CircleSlash, CircleX, Hand, Square, Workflow } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import { useNow } from '../chat/local'
import { ago, duration } from '../chat/logic/parts'
import { useTerms } from '../code/ws'
import * as T from '../code/tabs'
import { Button, cx, Empty, IconButton, Logo, Spinner } from '../ui'
import { clearFinished, useJobs } from './running'
import type { Job } from './jobs'
import { showTab } from './state'

const st = () => useStore.getState()
function open(j: Job) {
  if (j.sessionId && j.sessionId === st().side?.id) return showTab(T.SIDE)
  if (!j.sessionId) return st().setView('automations')
  if (j.sessionId === st().session?.id) return st().setView('session')
  void st().openSession(j.sessionId)
}
function Card({ j, now }: { j: Job; now: number }) {
  const [stopping, setStopping] = useState(false), side = useStore(s => s.side?.id === j.sessionId && !!j.sessionId)
  const stop = async () => { setStopping(true); if (await st().guard(async () => { await (j.runId ? api.automationStop(j.runId) : api.turnCancel(j.sessionId!)); return true }) === undefined) setStopping(false) }
  return (
    <li className={cx('pn-job', j.waiting && 'is-waiting')}>
      <button type="button" className="pn-jobmain" onClick={() => open(j)} aria-label={`Open ${j.title}`}>
        <span className="pn-jobico">{j.brand ? <Logo brand={j.brand} size={18} /> : <Workflow size={16} aria-hidden />}</span>
        <span className="pn-jobtext"><b>{j.title}</b><small>{[side && 'Side chat', j.runId && 'Automation', j.project].filter(Boolean).map(x => <i key={String(x)}>{x}</i>)}<i>{duration(Math.max(0, now - j.startedAt))}</i></small>
          <span className="pn-step">{j.waiting ? <><Hand size={13} aria-hidden />Needs your approval</> : <><Spinner size={12} /><span>{j.step}</span></>}</span></span>
      </button>
      <IconButton label={`Stop ${j.title}`} tip="left" size="s" disabled={stopping} onClick={() => void stop()}><Square size={12} fill="currentColor" /></IconButton>
    </li>
  )
}
const END = { done: { Icon: CircleCheck, text: 'Finished' }, error: { Icon: CircleX, text: 'Failed' }, cancelled: { Icon: CircleSlash, text: 'Stopped' } }
export default function Running() {
  const { running, finished } = useJobs(), [all, setAll] = useState(false), now = useNow(true), failed = finished.filter(j => j.status === 'error').length, terms = useTerms(s => s.list.filter(t => t.exited === null).length)
  return (
    <section className="pn-running" aria-label="Background tasks">
      {running.length > 0 ? <><h3>Running {running.length}</h3><ul>{running.map(j => <Card key={j.key} j={j} now={now} />)}</ul></>
        : <Empty icon={<Workflow size={20} />} title="Nothing is running" body="Replies in any session and automations show up here while they work." />}
      {terms > 0 && <p className="pn-terms">{terms === 1 ? '1 terminal is open' : `${terms} terminals are open`}<Button size="s" variant="ghost" onClick={() => showTab(T.TERMINAL)}>Show</Button></p>}
      {finished.length > 0 && <>
        <div className="pn-donehead"><button type="button" aria-expanded={all} onClick={() => setAll(!all)}>Finished {finished.length}{failed > 0 && <> · <span className="pn-bad">{failed} failed</span></>}<ChevronRight size={14} aria-hidden /></button>{all && <Button size="s" variant="ghost" onClick={clearFinished}>Clear</Button>}</div>
        {all && <ul>{finished.map(j => { const E = END[j.status as keyof typeof END]; return (
          <li key={j.key} className={cx('pn-done', j.status === 'error' && 'is-bad')}><button type="button" onClick={() => open(j)} aria-label={`Open ${j.title}. ${E.text}`}><E.Icon size={15} aria-hidden /><span className="pn-jobtext"><b>{j.title}</b><small><i>{E.text}</i>{j.project && <i>{j.project}</i>}<i>{duration(Math.max(0, j.endedAt! - j.startedAt))}</i><i>{ago(j.endedAt!, now)}</i></small>{j.step && <span className="pn-step"><span>{j.step}</span></span>}</span></button></li>) })}</ul>}
      </>}
    </section>
  )
}
