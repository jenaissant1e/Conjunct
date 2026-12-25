import './agents.css'
import { useEffect } from 'react'
import { Check, Drama, Settings2 } from 'lucide-react'
import { useStore } from '../lib/store'
import type { Persona } from '../lib/types'
import { cx, Popover } from '../ui'
import { useLocal } from '../chat/local'
import { ICONS, needPersonas, usePersonaFor, usePersonas } from './personas'

export function Face({ p, size = 24 }: { p: Pick<Persona, 'icon' | 'color'>; size?: number }) { const I = ICONS[p.icon] ?? ICONS.bot; return <span className="ag-face" data-color={p.color} style={{ width: size, height: size }} aria-hidden><I size={Math.round(size * .56)} /></span> }

/** Chooses one of the user's own agents, for this chat or for its second AI. */
export function PersonaPicker({ target = 'main' }: { target?: 'main' | 'duo' }) {
  const list = usePersonas(s => s.list), fresh = useLocal(s => s.newPersona), id = useStore(s => (target === 'duo' ? (s.duo ? s.duo.persona : s.duoPersona) : s.session ? s.session.persona : fresh)) ?? null
  useEffect(needPersonas, [])
  const now = list?.find(p => p.id === id)
  return (
    <Popover side={target === 'duo' ? 'bottom' : 'top'} align={target === 'duo' ? 'end' : 'start'} className="ag-pop" label="Your agents" trigger={
      <button type="button" className={cx('ch-tool-btn', now && 'is-on')} aria-label={now ? `Agent: ${now.name}. Change` : 'Choose one of your agents'} title={now ? now.description || now.name : 'Your agents'}>
        {now ? <><Face p={now} size={18} /><span className="ch-hide-tight ag-now">{now.name}</span></> : <Drama size={15} aria-hidden />}
      </button>}>
      {close => <div className="ui-list" role="radiogroup" aria-label="Your agents">
        <button type="button" role="radio" aria-checked={!now} className="ch-opt" onClick={() => { close(); void usePersonaFor(null, target) }}><span><b>No agent</b><small>The AI as it is</small></span>{!now && <Check size={14} aria-hidden />}</button>
        {list?.map(p => <button key={p.id} type="button" role="radio" aria-checked={p === now} className="ch-opt ag-opt" onClick={() => { close(); void usePersonaFor(p, target) }}><Face p={p} /><span><b>{p.name}</b>{p.description && <small>{p.description}</small>}</span>{p === now && <Check size={14} aria-hidden />}</button>)}
        <button type="button" className="ch-opt ag-manage" onClick={() => { close(); useStore.getState().setView('agents') }}><Settings2 size={14} aria-hidden /><span>Create and edit agents</span></button>
      </div>}
    </Popover>
  )
}
