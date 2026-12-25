import './chat.css'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { ArrowUpRight, Plus, RotateCcw, Square, X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Model } from '../lib/types'
import { Button, IconButton, Logo } from '../ui'
import { adoptSide, startSide, stopSide, useNow, useSide } from './local'
import { compact, duration } from './logic/parts'
import { AssistantBody, ErrorNote, Waiting } from './MessageView'
import { ModelDialog } from './ModelPicker'

/** Kept outside the component so a comparison goes on while the user looks at something else. */
const useCompare = create<{ picks: string[]; text: string; asked: string; cols: { modelKey: string; sessionId: string | null; error?: string }[]; starting: boolean }>(() => ({ picks: [], text: '', asked: '', cols: [], starting: false }))
const title = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 60)

async function run() {
  const { picks, text, starting } = useCompare.getState(), q = text.trim(); if (starting || picks.length < 2 || !q) return
  useCompare.setState({ starting: true, asked: q, cols: picks.map(modelKey => ({ modelKey, sessionId: null })) })
  await Promise.all(picks.map(async (modelKey, i) => {
    const put = (p: { sessionId?: string; error?: string }) => useCompare.setState(s => ({ cols: s.cols.map((c, j) => (j === i ? { ...c, ...p } : c)) }))
    try {
      const model = useStore.getState().models.find(m => m.key === modelKey), s = await api.sessionCreate('chat')
      // Archived until the user picks one, so three copies do not fill the sidebar.
      await api.sessionUpdate(s.id, { title: `Compare: ${title(q)}`, archived: true, modelKey })
      put({ sessionId: s.id }); await startSide(s.id, q, [], modelKey, model?.defaultEffort)
    } catch (e) { put({ error: e instanceof Error ? e.message : String(e) }) }
  }))
  useCompare.setState({ starting: false })
  await useStore.getState().guard(async () => useStore.setState({ sessions: await api.sessionsList() }))
}

function Column({ i }: { i: number }) {
  const col = useCompare(s => s.cols[i]), r = useSide(s => (col?.sessionId ? s.runs[col.sessionId] : undefined)), model = useStore(s => s.models.find(m => m.key === col?.modelKey)), asked = useCompare(s => s.asked)
  const busy = !!r?.busy, now = useNow(busy, 200); if (!col) return null
  const m = r?.message, err = col.error ?? r?.error ?? m?.error, took = r ? (busy ? now - r.startedAt : m?.durationMs) : undefined
  return (
    <section className="ch-colm" aria-label={`Answer from ${model?.name ?? 'AI'}`}>
      <header>{model && <Logo brand={model.brand} size={18} />}<b>{model?.name ?? col.modelKey}</b><span className="ch-grow" />{busy && col.sessionId && <IconButton size="s" label="Stop" onClick={() => stopSide(col.sessionId!)}><Square size={11} fill="currentColor" /></IconButton>}</header>
      <div className="ch-colm-body" tabIndex={0}>
        {m && <AssistantBody m={m} live={busy} />}
        {!err && (!r || (busy && !m?.parts.length)) && <Waiting since={r?.startedAt ?? Date.now()} brand={model?.brand} />}
        {m?.status === 'cancelled' && <p className="ch-dim">You stopped this reply.</p>}
        {err && <ErrorNote text={err} />}
      </div>
      <footer><span className="ch-dim ch-num">{took ? duration(took) : ''}{r?.firstAt ? ` · first words after ${duration(r.firstAt - r.startedAt)}` : ''}{m?.tokens?.total ? ` · ${compact(m.tokens.total)} tokens` : ''}</span><span className="ch-grow" />
        {m && !err && <Button size="s" icon={<ArrowUpRight size={13} />} onClick={() => adoptSide(col.sessionId!, title(asked))}>Continue with this one</Button>}</footer>
    </section>
  )
}
export default function CompareView() {
  const { picks, text, cols, asked, starting } = useCompare(), models = useStore(s => s.models), favs = useStore(s => s.settings?.favorites), cur = useStore(s => s.modelKey), running = useSide(s => cols.some(c => c.sessionId && s.runs[c.sessionId]?.busy)), [slot, setSlot] = useState<number | null>(null)
  useEffect(() => {
    const ok = picks.filter(k => models.some(m => m.key === k)); if (ok.length >= 2 || models.length < 2) return
    // Start with the current AI and one from another company.
    const first = models.find(m => m.key === (ok[0] ?? cur)) ?? models[0], pool = [...models.filter(m => favs?.includes(m.key)), ...models], other = pool.find(m => m.brand !== first.brand) ?? models.find(m => m !== first)!
    useCompare.setState({ picks: [first.key, other.key] })
  }, [models])
  const set = (l: string[]) => useCompare.setState({ picks: l }), pick = (m: Model) => { if (slot !== null) set(slot < picks.length ? picks.map((k, i) => (i === slot ? m.key : k)) : [...picks, m.key]) }
  const reset = () => { cols.forEach(c => { if (c.sessionId && useSide.getState().runs[c.sessionId]?.busy) void stopSide(c.sessionId) }); useCompare.setState({ cols: [], text: asked, asked: '', starting: false }) }
  return (
    <div className="ch-compare">
      {!cols.length ? (
        <div className="ch-compare-set">
          <h1>Compare AIs</h1><p className="ch-dim">Ask once. Each AI answers on its own, at the same time. Then continue with the answer you like.</p>
          <div className="ch-slots">
            {picks.map((k, i) => { const m = models.find(x => x.key === k); return (
              <div key={k} className="ch-slot"><button type="button" onClick={() => setSlot(i)} aria-label={`AI ${i + 1}: ${m?.name}. Change`}>{m && <Logo brand={m.brand} size={18} />}<span><b>{m?.name}</b><small>{m?.company}</small></span></button>{picks.length > 2 && <IconButton size="s" label={`Remove ${m?.name}`} onClick={() => set(picks.filter(x => x !== k))}><X size={14} /></IconButton>}</div>
            ) })}
            {picks.length < 3 && models.length > picks.length && <button type="button" className="ch-slot is-add" onClick={() => setSlot(picks.length)}><Plus size={15} aria-hidden />Add a third</button>}
          </div>
          <form className="ch-box ch-compare-box" onSubmit={e => { e.preventDefault(); void run() }}>
            <textarea autoFocus rows={4} value={text} aria-label="Question for every AI" placeholder="What do you want to ask?" onChange={e => useCompare.setState({ text: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void run() } }} />
            <div className="ch-bar"><span className="ch-dim">Counts as one message on each AI's plan.</span><span className="ch-grow" /><Button type="submit" variant="primary" disabled={!text.trim() || picks.length < 2}>Ask {picks.length === 3 ? 'all three' : 'both'}</Button></div>
          </form>
          {models.length < 2 && <p className="ch-dim">Two AIs are needed. <button type="button" className="ch-link" onClick={() => useStore.getState().setView('connections')}>Open Connections</button></p>}
        </div>
      ) : <>
        <header className="ch-compare-head"><p className="selectable" title={asked}>{asked}</p><Button size="s" icon={<RotateCcw size={13} />} disabled={starting && !running} onClick={reset}>{running ? 'Stop and ask again' : 'Ask something else'}</Button></header>
        <div className="ch-cols" style={{ '--n': cols.length } as React.CSSProperties}>{cols.map((_, i) => <Column key={i} i={i} />)}</div>
      </>}
      <ModelDialog open={slot !== null} onClose={() => setSlot(null)} title="Choose an AI" exclude={picks} onPick={pick} />
    </div>
  )
}
