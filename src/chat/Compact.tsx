// Making room in a long chat: the AI writes a summary, and from then on works from that instead of everything before it.
import { useState } from 'react'
import { ChevronRight, FoldVertical } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Message, Session } from '../lib/types'
import { Button, cx } from '../ui'
import { dropRun as drop, useCompacting, type Run } from './compacting'
import { useNow } from './local'
import { compactText, contextUse } from './logic/compaction'
import { compact, duration, textOf } from './logic/parts'
import { Markdown } from './Markdown'
import { Ponder } from './MessageView'

export async function compactSession(focus = '') {
  const st = useStore.getState(), s = st.session, key = st.modelKey
  if (!s || !key || st.busy[s.id] || useCompacting.getState().runs[s.id]) return
  const last = s.messages[s.messages.length - 1]; if (!last || last.compacted) return st.toast('There is nothing new to compact.')
  const m = st.models.find(x => x.key === key), run: Run = { since: Date.now(), name: m?.name ?? 'The AI', brand: m?.brand }
  useCompacting.setState(x => ({ runs: { ...x.runs, [s.id]: run } }))
  await st.guard(async () => {
    const sum = (await api.quickAsk(key, compactText(s.messages, focus))).trim()
    if (useCompacting.getState().runs[s.id] !== run) return   // cancelled meanwhile
    const t = await api.sessionCompact(s.id, last.id, sum, key, contextUse(s.messages)?.used ?? 0, Date.now() - run.since)
    if (useStore.getState().session?.id === t.id) useStore.setState({ session: t })
  })
  if (useCompacting.getState().runs[s.id] === run) drop(s.id)
}

export function Compacting({ session }: { session: Session }) {
  const run = useCompacting(s => s.runs[session.id]), now = useNow(!!run), busy = useStore(s => !!s.busy[session.id]), u = contextUse(session.messages), full = u ? u.used / u.size : 0
  if (!run) return full > .85 && !busy ? <div className="ch-changes" role="status"><header><FoldVertical size={15} aria-hidden /><b>This chat is {Math.min(100, Math.round(full * 100))}% full</b><span className="ch-dim">A summary makes room and keeps answers good</span><span className="ch-grow" /><Button size="s" onClick={() => void compactSession()}>Compact now</Button></header></div> : null
  return <section className="ch-compact" role="status" aria-label="Compacting the conversation">
    <header><Ponder brand={run.brand} since={run.since} now={now} /><span className="ch-dim ch-num">{duration(now - run.since)}</span><span className="ch-grow" /><Button size="s" variant="ghost" onClick={() => drop(session.id)}>Cancel</Button></header>
    <p><b>Compacting the conversation</b><span className="ch-dim">{run.name} is summing it up{u ? `, ${compact(u.used)} tokens so far` : ''}</span></p>
    <div className="ch-compact-lines" aria-hidden><i /><i /><i /><i /></div>
  </section>
}

export function Compacted({ m, last, busy }: { m: Message; last: boolean; busy: boolean }) {
  const [open, setOpen] = useState(false), [wait, setWait] = useState(false), text = textOf(m), before = m.compacted?.before ?? 0
  const undo = async () => {
    const st = useStore.getState(), id = st.session?.id; if (!id) return
    setWait(true); await st.guard(async () => { const t = await api.sessionTruncate(id, m.id); if (useStore.getState().session?.id === t.id) useStore.setState({ session: t }) }); setWait(false)
  }
  return <section className="ch-compacted">
    <div className="ch-compacted-line"><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><FoldVertical size={14} aria-hidden />Conversation compacted{before > 0 && <span className="ch-dim ch-num">from {compact(before)} tokens</span>}<ChevronRight size={13} className={cx('ch-chev', open && 'is-open')} aria-hidden /></button></div>
    {open && <div className="ch-compacted-body"><p className="ch-dim">{m.modelName ?? 'The AI'} wrote this summary. The AI works from it; everything above stays here for you to read.</p><Markdown text={text} live={false} /></div>}
    {last && <div className="ch-compacted-foot"><Button size="s" variant="ghost" loading={wait} disabled={busy} onClick={undo}>Undo compaction</Button></div>}
  </section>
}
