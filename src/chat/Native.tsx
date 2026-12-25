// Replies the way each AI's own app shows them: Claude, ChatGPT (Codex), Antigravity and OpenCode.
import './native.css'
import { useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { useStore } from '../lib/store'
import type { Artifact, Message, ProviderId, ToolCall } from '../lib/types'
import { cx } from '../ui'
import { antigravityLine, antigravitySteps, claudeLine, exploredLine, codexLine, count, type Flavor, gist, opencodeLine, running } from './logic/flavor'
import { segments, type Segment } from './logic/parts'
import { isTodo, todosIn } from './logic/steps'
import { Markdown } from './Markdown'
import { Command, DiffView, Stat, ToolRow } from './Tools'
import { useNow } from './local'
import { useLook } from './work'

const APPS: ProviderId[] = ['claude', 'codex', 'antigravity', 'opencode']
/** The app whose style a reply has, or null for Conjunct's own. */
export function useFlavor(modelKey?: string): Flavor | null {
  const own = useLook(s => s.own), p = useStore(s => s.models.find(m => m.key === modelKey)?.provider) ?? modelKey?.split(/[/:]/)[0]
  return own && APPS.includes(p as ProviderId) ? (p as ProviderId) : null
}

function Fold({ line, children, open: start = false, live, className }: { line: ReactNode; children?: ReactNode; open?: boolean; live?: boolean; className?: string }) {
  const [mine, setMine] = useState<boolean | null>(null), open = mine ?? start
  return <div className={cx('nv-fold', open && 'is-open', live && 'is-live', className)}><button type="button" className="nv-line" aria-expanded={children ? open : undefined} disabled={!children} onClick={() => setMine(!open)}>{line}{children && <ChevronRight size={14} aria-hidden />}</button>{open && children && <div className="nv-in">{children}</div>}</div>
}
/** What is behind a step: the command with its output, or the change. */
const Inside = ({ t }: { t: ToolCall }) => (t.kind === 'execute' ? <Command tool={t} /> : t.diff ? <DiffView diff={t.diff} /> : <ToolRow tool={t} />)
const bad = (l: ToolCall[]) => l.some(t => t.status === 'failed') && <span className="ch-bad">failed</span>

function Tools({ f, all }: { f: Flavor; all: ToolCall[] }) {
  const l = all.filter(t => !isTodo(t)); if (!l.length) return null
  if (f === 'claude') return <Fold live={l.some(running)} line={<><span>{claudeLine(l)}</span>{bad(l)}</>}>{l.map(t => <Inside key={t.id} t={t} />)}</Fold>
  if (f === 'antigravity') return <div className="nv-steps">{antigravitySteps(l).map(g => { const t = g[0], many = g.length > 1; return <Fold key={t.id} live={g.some(running)} line={<><span>{many ? exploredLine(g) : antigravityLine(t)}</span>{t.diff && <Stat diff={t.diff} />}{bad(g)}</>}>{g.map(x => <Inside key={x.id} t={x} />)}</Fold> })}</div>
  if (f === 'codex') return <div className="nv-steps">{l.map(t => { const [word, what] = codexLine(t); return <Fold key={t.id} live={running(t)} line={<><span>{word}</span><code>{what}</code>{t.diff && <Stat diff={t.diff} />}{bad([t])}</>}>{t.input || t.output || t.diff ? <Inside t={t} /> : undefined}</Fold> })}</div>
  return <div className="nv-steps">{l.map(t => { const [sign, what] = opencodeLine(t); return t.kind === 'execute' ? <Command key={t.id} tool={t} /> : <div key={t.id} className="nv-oc"><p className={cx(running(t) && 'is-live')}><i aria-hidden>{sign}</i><span>{what}</span>{bad([t])}</p>{t.diff && <DiffView diff={t.diff} />}</div> })}</div>
}

function Thought({ f, text, live }: { f: Flavor; text: string; live: boolean }) {
  const body = <Markdown text={text} live={live} />
  if (f === 'opencode') return <div className="nv-think"><b>Thinking:</b>{body}</div>
  if (f === 'antigravity') return <Fold key={live ? 'live' : 'done'} open={live} className="is-thought" line={live ? <><Dots f={f} /><b>Pondering</b></> : <span>Thought process</span>}>{body}</Fold>
  if (f === 'codex') return <Fold live={live} className="is-thought" line={<span>{live ? gist(text) || 'Thinking' : 'Thoughts'}</span>}>{body}</Fold>
  return <Fold live={live} className="is-thought" line={<span className="nv-gist">{gist(text)}</span>}>{body}</Fold>
}

/** The plan inside the reply, as Claude and Codex show it. The others keep it above the message box. */
function Plan({ m, live }: { m: Message; live: boolean }) {
  const l = useMemo(() => todosIn(m), [m]); if (!l) return null
  return <section className="nv-plan" aria-label="Plan"><h4>Plan</h4><ol>{l.map((t, i) => <li key={i} className={`is-${t.state}`}><i aria-hidden>{t.state === 'completed' && <Check size={10} strokeWidth={3.4} />}{t.state === 'in_progress' && <u className={cx(live && 'is-live')}><b /><b /><b /></u>}</i><span>{t.text}</span></li>)}</ol></section>
}
export const Dots = ({ f }: { f: Flavor }) => <span className={`nv-dots is-${f}`} aria-hidden><i /><i /><i /></span>
/** The last line while an AI works: what it does right now, and for how long. */
export function NativeLive({ f, m, since }: { f: Flavor; m?: Message; since: number }) {
  const now = useNow(true), part = m?.parts[m.parts.length - 1], t = part?.type === 'tool' ? part.tool : undefined, todo = m && todosIn(m)?.find(x => x.state === 'in_progress')?.text
  if (f === 'antigravity' && part?.type === 'thinking') return null            // its thought already says Pondering
  const word = f === 'claude' ? todo ?? (t && running(t) ? t.title || claudeLine([t]) : part?.type === 'text' ? 'Writing' : 'Thinking') : f === 'antigravity' ? (t && running(t) ? antigravityLine(t) : part?.type === 'text' ? 'Generating' : 'Pondering') : part?.type === 'text' ? 'Writing' : 'Working'
  return f === 'opencode' ? <div className="nv-live" role="status"><Dots f={f} /><span>esc <em>interrupt</em></span></div> : <div className="nv-live" role="status"><Dots f={f} /><span>{word}</span>{f !== 'antigravity' && <time className="ch-num" aria-hidden>{count(now - since)}</time>}</div>
}

const isPlan = (s: Segment) => s.type === 'tools' && s.tools.some(isTodo)
export function Native({ f, m, live, artifacts, memory }: { f: Flavor; m: Message; live: boolean; artifacts?: Artifact[]; memory: (s: Extract<Segment, { type: 'memory' }>) => ReactNode }) {
  const segs = useMemo(() => segments(m.parts), [m.parts]), planned = f === 'claude' || f === 'codex', at = planned ? segs.map(isPlan).lastIndexOf(true) : -1
  const agent = useStore(s => s.session?.agent) || 'build'
  return <div className={`nv is-${f}`}>
    {segs.map((s, i) => {
      const tail = live && i === segs.length - 1
      return <div key={s.key} className={`nv-seg is-${s.type}`}>{s.type === 'text' ? <Markdown text={s.text} live={tail} artifacts={artifacts} /> : s.type === 'thinking' ? <Thought f={f} text={s.text} live={tail} /> : s.type === 'tools' ? <Tools f={f} all={s.tools} /> : memory(s)}{i === at && <Plan m={m} live={live} />}</div>
    })}
    {!live && f === 'opencode' && <p className="nv-ocfoot"><b>{agent[0].toUpperCase() + agent.slice(1)}</b> · {m.modelName ?? 'AI'}{m.durationMs ? ` · ${count(m.durationMs)}` : ''}</p>}
    {live && m.parts.length > 0 && <NativeLive f={f} m={m} since={m.createdAt} />}
  </div>
}
