import { useEffect, useState } from 'react'
import { ArrowUpRight, Square, X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Message } from '../lib/types'
import { Button, IconButton, Logo } from '../ui'
import { adoptSide, dropSecond, stopSide, useSide } from './local'
import { AssistantBody, ErrorNote, Facts, Waiting } from './MessageView'

/** Another AI's independent answer, shown under the first one. It lives in its own session, so it survives restarts. */
export function SecondOpinion({ answerId, sessionId }: { answerId: string; sessionId: string }) {
  const run = useSide(s => s.runs[sessionId]), [saved, setSaved] = useState<Message | null>(null), [gone, setGone] = useState(false)
  const models = useStore(s => s.models)
  useEffect(() => {
    if (run) return
    let on = true
    api.sessionGet(sessionId).then(s => { if (on) { const m = s.messages.filter(x => x.role === 'assistant').pop(); if (m) setSaved(m); else setGone(true) } }, () => on && setGone(true))
    return () => { on = false }
  }, [sessionId, !run])
  const m = run?.message ?? saved, model = models.find(x => x.key === (m?.modelKey ?? run?.modelKey)), brand = m?.brand ?? model?.brand
  if (gone && !run) return null
  return (
    <section className="ch-second" aria-label="Second opinion">
      <header>{brand && <Logo brand={brand} size={16} />}<span>Second opinion from {m?.modelName ?? model?.name ?? 'another AI'}</span>
        {run?.busy && <IconButton size="s" label="Stop" onClick={() => stopSide(sessionId)}><Square size={11} fill="currentColor" /></IconButton>}
        <IconButton size="s" label="Hide" onClick={() => dropSecond(answerId, sessionId)}><X size={14} /></IconButton></header>
      {m && <AssistantBody m={m} live={!!run?.busy} />}
      {run?.busy && !m?.parts.length && <Waiting since={run.startedAt} brand={brand} />}
      {(run?.error || m?.error) && <ErrorNote text={(run?.error || m?.error)!} />}
      {!run?.busy && m && <footer><Button size="s" variant="ghost" icon={<ArrowUpRight size={13} />} onClick={() => adoptSide(sessionId)}>Continue with this one</Button><Facts m={m} /></footer>}
    </section>
  )
}
