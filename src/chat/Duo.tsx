// Two AIs in one chat: every message goes to both, and they answer next to each other at the same time.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ChevronDown, MessagesSquare, Square, Users, X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Model } from '../lib/types'
import { Button, cx, IconButton, Logo, Popover, Tooltip } from '../ui'
import { PersonaPicker } from '../agents/PersonaPicker'
import { EffortSlider } from './EffortSlider'
import { focusComposer, useLocal } from './local'
import { effortLabel } from './logic/models'
import { textOf } from './logic/parts'
import { Waiting } from './MessageView'
import { ModelList } from './ModelPicker'
import { Ask, Row } from './PlainRows'

const st = () => useStore.getState()
const useModel = (key: string | null) => useStore(s => s.models.find(m => m.key === key))
export const useDuoOn = () => useStore(s => !!s.duoModel)

/** In the message box: adds a second AI, or changes or removes the one that is there. */
export function DuoPicker() {
  const key = useStore(s => s.duoModel), main = useStore(s => s.modelKey), many = useStore(s => s.models.length > 1), model = useModel(key)
  if (!many) return null
  return (
    <Popover align="end" side="top" className="ch-models-pop" label={key ? 'Second AI' : 'Add a second AI'} trigger={
      <button type="button" className={cx('ch-pick ch-pick-duo', key && 'is-on')} aria-label={model ? `Second AI: ${model.name}. Change or remove` : 'Talk to a second AI at the same time'} title={key ? 'Second AI' : 'Talk to a second AI at the same time'}>
        {key ? <><span aria-hidden>+</span>{model && <Logo brand={model.brand} size={16} />}<span className="ch-pick-name">{model?.name ?? 'Not available'}</span></> : <Users size={15} aria-hidden />}
      </button>}>
      {close => <>
        <div className="ch-duo-pop"><span>{key ? 'Both AIs get every message.' : 'Pick a second AI. Both get every message and answer at the same time.'}</span>{key && <Button size="s" variant="ghost" onClick={() => { close(); void st().setDuo(null); focusComposer() }}>Remove</Button>}</div>
        <ModelList value={key} exclude={main ? [main] : undefined} onPick={m => { close(); void st().setDuo(m.key); focusComposer() }} />
      </>}
    </Popover>
  )
}

function Head({ model, busy, effort, onStop, children }: { model?: Model; busy: boolean; effort?: string | null; onStop: () => void; children?: React.ReactNode }) {
  return <header className="ch-duo-head">{model && <Logo brand={model.brand} size={17} />}<b>{model?.name ?? 'This AI is not available'}</b>{effort && !/^(none|off|default)$/i.test(effort) && !children && <span className="ch-dim">{effortLabel(effort)}</span>}<span className="ch-grow" />
    {busy && <IconButton size="s" label={`Stop ${model?.name ?? 'this AI'}`} onClick={onStop}><Square size={11} fill="currentColor" /></IconButton>}{children}</header>
}
export function MainHead() {
  const id = useStore(s => s.session?.id), model = useModel(useStore(s => s.modelKey)), busy = useStore(s => !!(s.session && s.busy[s.session.id])), effort = useStore(s => s.effort)
  return <Head model={model} busy={busy} effort={effort} onStop={() => id && void st().guard(() => api.turnCancel(id))} />
}

/** The second AI's column. */
export function DuoColumn() {
  const duo = useStore(s => s.duo), session = useStore(s => s.session), key = useStore(s => s.duoModel), effort = useStore(s => s.duoEffort), busy = useStore(s => !!(s.duo && s.busy[s.duo.id])), perms = useStore(s => s.permissions), pending = useLocal(s => (session ? s.pending[session.id] : undefined))
  const model = useModel(key), box = useRef<HTMLDivElement>(null), stuck = useRef(true), [away, setAway] = useState(false)
  const l = duo?.messages ?? [], last = l[l.length - 1], mine = perms.filter(p => p.sessionId === duo?.id)
  // The user's words show here at once too, until this AI's own copy of them arrives. A retry of the first AI is not for this one.
  const wait = pending && !pending.replaces && !l.some(m => m.role === 'user' && m.createdAt >= pending.m.createdAt) ? pending.m : null
  const missed = !busy && !pending && session?.messages.length && (() => { const a = [...session.messages].reverse().find(m => m.role === 'user'), b = [...l].reverse().find(m => m.role === 'user'); return !!a && a.createdAt - (b?.createdAt ?? 0) > 60_000 && textOf(a) !== (b ? textOf(b) : '') })()
  useEffect(() => { stuck.current = true; setAway(false) }, [duo?.id, wait?.createdAt])
  useLayoutEffect(() => { const el = box.current; if (el && stuck.current) el.scrollTop = el.scrollHeight })
  const now = effort ?? model?.defaultEffort ?? model?.efforts[0]
  return (
    <section className="ch-duo-col" aria-label={`Second AI: ${model?.name ?? ''}`}>
      <Head model={model} busy={busy} onStop={() => duo && void st().guard(() => api.turnCancel(duo.id))}>
        {session?.space === 'code' && <Tooltip label="So the two never change the same files, only the first AI edits. This one reads the project, answers and plans."><span className="ch-duo-tag" tabIndex={0}>Reads only</span></Tooltip>}
        <PersonaPicker target="duo" />
        {model && model.efforts.length > 0 && now && <Popover align="end" className="ef-pop" label="Thinking level of the second AI" trigger={<button type="button" className="ch-pick" aria-label={`Thinking: ${effortLabel(now)}. Change`}><span>{effortLabel(now)}</span><ChevronDown size={13} aria-hidden /></button>}><EffortSlider key={model.key} brand={model.brand} autoFocus efforts={model.efforts} value={now} onChange={e => void st().setDuo(model.key, e)} /></Popover>}
        <IconButton size="s" label="Remove the second AI" onClick={() => void st().setDuo(null).then(() => { if (duo && !st().duo) st().toast('The second AI left. Its answers are kept as a chat of their own.') })}><X size={15} /></IconButton>
      </Head>
      <div className="ch-duo-scroll" ref={box} tabIndex={0} onScroll={e => { const el = e.currentTarget, gap = el.scrollHeight - el.scrollTop - el.clientHeight; stuck.current = gap < 40; setAway(gap > 160) }}>
        <div className="ch-duo-msgs" role="log" aria-label="Second AI's messages" aria-live="off">
          {l.map((m, i) => <Row key={m.id} m={m} onRetry={i === l.length - 1 && !busy ? () => void st().retryDuo() : undefined} />)}
          {wait && <Row m={wait} />}{(wait || (busy && last?.role !== 'assistant')) && <Waiting since={(wait ?? last)?.createdAt ?? Date.now()} brand={model?.brand} />}
          {mine.map(p => <Ask key={p.requestId} p={p} />)}
          {!l.length && !wait && <p className="ch-dim">{model?.name ?? 'This AI'} joins with your next message.</p>}
          {missed && !!l.length && <p className="ch-dim">This AI did not get your last message. It gets the next one.</p>}
        </div>
      </div>
      {away && <button type="button" className="ch-jump" onClick={() => { const el = box.current; if (el) { stuck.current = true; el.scrollTop = el.scrollHeight } }}><ArrowDown size={14} aria-hidden />Jump to latest</button>}
      <p className="sr-only" role="status">{busy ? 'The second AI is answering' : ''}{mine.length ? 'The second AI needs your permission' : ''}</p>
    </section>
  )
}

/** Above the message box once both have answered. */
export function Discuss() {
  const ok = useStore(s => { const a = s.session?.messages.at(-1), b = s.duo?.messages.at(-1); return !!(s.session && s.duo && !s.busy[s.session.id] && !s.busy[s.duo.id] && a?.status === 'done' && b?.status === 'done') })
  return ok ? <div className="ch-discuss"><Button size="s" variant="ghost" icon={<MessagesSquare size={14} />} title="Each AI gets the other's answer and responds to it" onClick={() => void st().discuss()}>Let them respond to each other</Button></div> : null
}
