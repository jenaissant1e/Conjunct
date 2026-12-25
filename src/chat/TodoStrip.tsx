import { useMemo, useState } from 'react'
import { Check, ChevronDown, ListChecks } from 'lucide-react'
import { useStore } from '../lib/store'
import { cx, Spinner } from '../ui'
import { todosIn } from './logic/steps'
import { useFlavor } from './Native'

/** The AI's own to-do list, above the message box while it works through it. */
export function TodoStrip() {
  const last = useStore(s => s.session?.messages[s.session.messages.length - 1]), busy = useStore(s => !!(s.session && s.busy[s.session.id])), list = useMemo(() => todosIn(last), [last]), [open, setOpen] = useState(true)
  const flavor = useFlavor(last?.modelKey)
  if (!list || flavor === 'claude' || flavor === 'codex') return null   // those show it inside the reply
  const done = list.filter(t => t.state === 'completed').length, now = list.find(t => t.state === 'in_progress')
  if (!busy && done === list.length) return null                // finished: the reply says the rest
  return (
    <section className="ch-todo" aria-label={`Plan: ${done} of ${list.length} done`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}><ListChecks size={14} aria-hidden /><b>{open || !now ? 'Plan' : now.text}</b><span className="ch-num">{done} of {list.length}</span><i aria-hidden><u style={{ transform: `scaleX(${done / list.length})` }} /></i><ChevronDown size={14} aria-hidden /></button>
      {open && <ol>{list.map((t, i) => <li key={i} className={cx(`is-${t.state}`)}>{t.state === 'completed' ? <Check size={13} aria-label="Done" /> : t.state === 'in_progress' && busy ? <Spinner size={12} label="Now" /> : <i aria-hidden />}<span>{t.text}</span></li>)}</ol>}
    </section>
  )
}
