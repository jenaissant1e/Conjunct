import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react'
import { useStore } from '../lib/store'
import { Button, cx, IconButton } from '../ui'
import { sendMessage } from './local'
import { answerText, isAnswered, questionsIn, type Answer, type Question } from './logic/questions'

/** Cards the user closed, for this run of the app. The answer can still be typed. */
const closed = new Set<string>()
/** The questions of the last reply, until something is sent. */
export function useOpenQuestions(): { id: string; list: Question[] } | null {
  const last = useStore(s => s.session?.messages[s.session.messages.length - 1]), busy = useStore(s => !!(s.session && s.busy[s.session.id]))
  return useMemo(() => { const list = busy || !last || closed.has(last.id) ? null : questionsIn(last); return list && { id: last!.id, list } }, [last, busy])
}
export function QuestionCard({ list, id }: { list: Question[]; id: string }) {
  const [at, setAt] = useState(0), [answers, setAnswers] = useState<(Answer | undefined)[]>([]), [sending, setSending] = useState(false), [gone, setGone] = useState(false), box = useRef<HTMLElement>(null), own = useRef<HTMLInputElement>(null)
  const q = list[at], a = answers[at] ?? { picked: [], own: '' }, last = at === list.length - 1, some = answers.some(isAnswered)
  // After the message box took the keyboard, unless the user is already writing there.
  useEffect(() => { const t = setTimeout(() => { const on = document.activeElement; if (!(on instanceof HTMLTextAreaElement && on.value) && !box.current?.contains(on)) box.current?.focus({ preventScroll: true }) }, 80); return () => clearTimeout(t) }, [at])
  if (gone) return null
  const put = (n: Answer) => { const l = [...answers]; l[at] = n; setAnswers(l); return l }
  const send = async (l: (Answer | undefined)[]) => { if (sending) return; setSending(true); if (!(await sendMessage(answerText(list, l), []))) setSending(false) }
  const next = (l = answers) => { if (last) void send(l); else setAt(at + 1) }
  const pick = (label: string) => {
    if (q.multiple) return void put({ ...a, picked: a.picked.includes(label) ? a.picked.filter(x => x !== label) : [...a.picked, label] })
    const l = put({ picked: [label], own: '' }); if (!last) setTimeout(() => setAt(i => (i === at ? at + 1 : i)), 140); else if (list.length === 1) void send(l)
  }
  const skip = () => next(put({ picked: [], own: '' }))
  const key = (e: React.KeyboardEvent) => {
    const typing = e.target === own.current
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && (typing || e.target === box.current)) { e.preventDefault(); if (isAnswered(a)) next(); return }
    if (typing || e.ctrlKey || e.altKey || e.metaKey) return
    const n = Number(e.key); if (n >= 1 && n <= q.options.length) { e.preventDefault(); pick(q.options[n - 1].label) } else if (n === q.options.length + 1) { e.preventDefault(); own.current?.focus() }
    if (e.key === 'ArrowLeft' && at > 0) { e.preventDefault(); setAt(at - 1) } else if (e.key === 'ArrowRight' && !last) { e.preventDefault(); setAt(at + 1) }
  }
  return (
    <section ref={box} className="ch-ask" tabIndex={-1} aria-label={`Question ${at + 1} of ${list.length}: ${q.question}`} onKeyDown={key}>
      <header>
        {list.length > 1 ? <div className="ch-ask-steps" role="tablist" aria-label="Questions">{list.map((x, i) => <button key={i} type="button" role="tab" aria-selected={i === at} className={cx(i === at && 'is-on')} onClick={() => setAt(i)}>{isAnswered(answers[i]) && <Check size={12} aria-label="Answered" />}{x.header || `Question ${i + 1}`}</button>)}</div> : <span className="ch-ask-one">{q.header || 'Question'}</span>}
        <IconButton size="s" label="Close and type an answer instead" onClick={() => { closed.add(id); setGone(true) }}><X size={14} /></IconButton>
      </header>
      <h3>{q.question}</h3>
      {q.multiple && <p className="ch-dim">Choose as many as you like.</p>}
      <div className="ch-ask-list" role={q.multiple ? 'group' : 'radiogroup'} aria-label={q.question}>
        {q.options.map((o, i) => { const on = a.picked.includes(o.label); return (
          <button key={o.label} type="button" role={q.multiple ? 'checkbox' : 'radio'} aria-checked={on} className={cx('ch-ask-opt', on && 'is-on')} disabled={sending} onClick={() => pick(o.label)}>
            <kbd aria-hidden>{on ? <Check size={13} /> : i + 1}</kbd><span><b>{o.label}{o.recommended && <em>Recommended</em>}</b>{o.description && <small>{o.description}</small>}</span>
          </button>
        ) })}
        <label className={cx('ch-ask-opt is-own', !!a.own.trim() && 'is-on')}><kbd aria-hidden>{a.own.trim() ? <Check size={13} /> : q.options.length + 1}</kbd><input ref={own} value={a.own} maxLength={600} disabled={sending} placeholder={q.options.length ? 'Something else: type your own answer' : 'Type your answer'} aria-label="Your own answer" onChange={e => put({ picked: q.multiple ? a.picked : [], own: e.target.value })} /></label>
      </div>
      <footer>
        {at > 0 && <Button size="s" variant="ghost" icon={<ArrowLeft size={13} />} onClick={() => setAt(at - 1)}>Back</Button>}
        <span className="ch-grow" />
        <Button size="s" variant="ghost" disabled={sending} onClick={skip}>You decide</Button>
        <Button size="s" variant="primary" loading={sending} disabled={last ? !some : !isAnswered(a)} onClick={() => next()}>{last ? 'Send' : <span className="ch-ask-next">Next<ArrowRight size={13} /></span>}</Button>
      </footer>
    </section>
  )
}
