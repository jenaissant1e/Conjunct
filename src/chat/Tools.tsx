import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRightLeft, Brain, Check, ChevronRight, FilePen, FileText, FileX, Globe, Search, ShieldQuestion, Terminal, Wrench, X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Access, PermissionRequest, ToolCall } from '../lib/types'
import { Button, cx, Segmented, Spinner } from '../ui'
import { refreshSettings } from './access'
import { setAccess } from './commands'
import { focusComposer, rootOf, sendMessage, useLocal } from './local'
import { accessNote, folderName, kindOf, modeOf } from './logic/access'
import { diffLines, diffStat, hunks } from './logic/diff'
import { toolSummary } from './logic/parts'
import { isTodo } from './logic/steps'
import { tail, useWork } from './work'

const ICON: Record<ToolCall['kind'], typeof Wrench> = { read: FileText, edit: FilePen, delete: FileX, move: ArrowRightLeft, search: Search, execute: Terminal, think: Brain, fetch: Globe, other: Wrench }
const LIMIT = 400
const short = (path: string, root: string | null) => {
  const p = path.replace(/\\/g, '/'), r = root?.replace(/\\/g, '/').replace(/\/$/, '')
  return r && p.toLowerCase().startsWith(r.toLowerCase() + '/') ? p.slice(r.length + 1) : p
}
const useRoot = () => useStore(s => rootOf(s.session, s.project))

export const DiffView = memo(function DiffView({ diff }: { diff: NonNullable<ToolCall['diff']> }) {
  const [all, setAll] = useState(false), rows = useMemo(() => hunks(diffLines(diff.oldText, diff.newText)), [diff])
  if (!rows.length) return <p className="ch-tool-note">No visible change.</p>
  const shown = all ? rows : rows.slice(0, LIMIT)
  return (
    <div className="ch-diff selectable" role="region" aria-label={`Changes to ${diff.path}`} tabIndex={0}>
      <div className="ch-diff-in">
        {shown.map((l, i) => l.type === 'gap' ? <div key={i} className="ch-diff-gap">{l.text}</div> : (
          <div key={i} className={`ch-diff-l is-${l.type}`}><span className="ch-diff-n" aria-hidden>{l.b ?? l.a}</span><span className="ch-diff-s">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span><span>{l.text || ' '}</span></div>
        ))}
      </div>
      {rows.length > shown.length && <button type="button" className="ch-link ch-diff-more" onClick={() => setAll(true)}>Show {rows.length - shown.length} more lines</button>}
    </div>
  )
})
export function Stat({ diff }: { diff: NonNullable<ToolCall['diff']> }) {
  const s = useMemo(() => diffStat(diffLines(diff.oldText, diff.newText)), [diff])
  return <span className="ch-stat" aria-label={`${s.added} lines added, ${s.removed} removed`}>{s.added > 0 && <b className="is-add">+{s.added}</b>}{s.removed > 0 && <b className="is-del">-{s.removed}</b>}</span>
}
function Io({ label, text }: { label: string; text: string }) {
  const [all, setAll] = useState(false), long = text.length > 6000
  return <div className="ch-io"><span className="ch-io-label">{label}</span><pre tabIndex={0}>{long && !all ? text.slice(0, 6000) : text}</pre>{long && !all && <button type="button" className="ch-link" onClick={() => setAll(true)}>Show everything</button>}</div>
}

export const ToolRow = memo(function Row({ tool }: { tool: ToolCall }) {
  const [open, setOpen] = useState(false), root = useRoot(), inCode = useStore(s => s.space === 'code')
  const Icon = ICON[tool.kind] ?? Wrench, path = tool.diff?.path ?? tool.paths[0], more = !!(tool.input || tool.output || tool.diff)
  const cmd = tool.kind === 'execute', name = path && !cmd ? short(path, root) : tool.title || tool.kind
  return (
    <div className={cx('ch-tool', open && 'is-open', tool.status === 'failed' && 'is-failed')}>
      <div className="ch-tool-row">
        <button type="button" className="ch-tool-main" aria-expanded={more ? open : undefined} disabled={!more} onClick={() => setOpen(!open)}>
          <Icon size={14} aria-hidden /><span className={cx('ch-tool-name', (cmd || path) && 'is-mono')} title={name}>{name}</span>
          {tool.paths.length > 1 && <span className="ch-dim">and {tool.paths.length - 1} more</span>}
          {tool.diff && <Stat diff={tool.diff} />}
          <span className="ch-tool-state">{tool.status === 'running' || tool.status === 'pending' ? <Spinner size={12} label="Running" /> : tool.status === 'failed' ? <><X size={13} aria-hidden />Failed</> : <Check size={13} aria-label="Done" />}</span>
          {more && <ChevronRight size={13} className="ch-chev" aria-hidden />}
        </button>
        {inCode && path && !cmd && tool.kind !== 'delete' && <button type="button" className="ch-link" onClick={() => useStore.getState().openFile(path)}>Open</button>}
      </div>
      {open && <div className="ch-tool-body">{tool.diff && <DiffView diff={tool.diff} />}{tool.input && !tool.diff && <Io label={cmd ? 'Command' : 'Input'} text={tool.input} />}{tool.output && <Io label="Output" text={tool.output} />}</div>}
    </div>
  )
})

/** A command the way a terminal shows it: what was run, then what it answered. */
export const Command = memo(function Command({ tool }: { tool: ToolCall }) {
  const [all, setAll] = useState(false), busy = tool.status === 'running' || tool.status === 'pending', out = useMemo(() => tail(tool.output ?? ''), [tool.output]), full = tool.output ?? ''
  return (
    <div className={cx('ch-cmdrun', tool.status === 'failed' && 'is-failed')}>
      <div className="ch-cmdrun-line"><span aria-hidden>$</span><code className="selectable">{tool.input || tool.title}</code><span className="ch-tool-state">{busy ? <Spinner size={12} label="Running" /> : tool.status === 'failed' ? <><X size={13} aria-hidden />Failed</> : <Check size={13} aria-label="Done" />}</span></div>
      {out.text && <pre className="selectable" tabIndex={0}>{all ? full : out.text}</pre>}
      {out.hidden > 0 && <button type="button" className="ch-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `Show ${out.hidden} earlier ${out.hidden === 1 ? 'line' : 'lines'}`}</button>}
    </div>
  )
})
/** An edit with its change in view; everything else is one line, with the reason when it failed. */
const Step = memo(function Step({ tool }: { tool: ToolCall }) {
  if (tool.kind === 'execute') return <Command tool={tool} />
  return <><ToolRow tool={tool} />{tool.diff ? <div className="ch-step-more"><Whole what="change"><DiffView diff={tool.diff} /></Whole></div> : tool.status === 'failed' && tool.output && <div className="ch-step-more"><pre className="ch-step-why selectable" tabIndex={0}>{tail(tool.output).text}</pre></div>}</>
})

export const ToolGroup = memo(function ToolGroup({ tools, live }: { tools: ToolCall[]; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null), full = useWork(s => s.show === 'full')
  if (full) return <div className="ch-tools is-full">{tools.filter(t => !isTodo(t)).map(t => <Step key={t.id} tool={t} />)}</div>
  if (tools.length === 1) return <div className="ch-tools"><ToolRow tool={tools[0]} /></div>
  const failed = tools.filter(t => t.status === 'failed').length, now = live ? tools.find(t => t.status === 'running' || t.status === 'pending') : undefined, show = open ?? false
  return (
    <div className="ch-tools">
      <button type="button" className={cx('ch-group', show && 'is-open')} aria-expanded={show} onClick={() => setOpen(!show)}>
        {now ? <Spinner size={13} /> : <Wrench size={14} aria-hidden />}<span>{toolSummary(tools)}</span>{failed > 0 && <span className="ch-bad">{failed} failed</span>}<ChevronRight size={13} className="ch-chev" aria-hidden />
      </button>
      {show ? <div className="ch-group-rows">{tools.map(t => <ToolRow key={t.id} tool={t} />)}</div> : now && <ToolRow tool={now} />}
    </div>
  )
})

/** Shows a long command or change in a short box, with a button that opens all of it. */
function Whole({ children, what }: { children: ReactNode; what: string }) {
  const box = useRef<HTMLDivElement>(null), [cut, setCut] = useState(false), [all, setAll] = useState(false)
  useLayoutEffect(() => {
    const el = box.current?.firstElementChild; if (!el || all) return
    const ro = new ResizeObserver(() => setCut(el.scrollHeight > el.clientHeight + 2)); ro.observe(el); return () => ro.disconnect()
  }, [all])
  return <div ref={box} className={cx('ch-whole', all && 'is-all')}>{children}{(cut || all) && <button type="button" className="ch-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `Show the whole ${what}`}</button>}</div>
}
const ARM = 700
/** The AI is waiting. Nothing here takes focus by itself, and for a moment after it appears nothing here approves, so typing or a click meant for something else can't. */
export function PermissionCard({ request }: { request: PermissionRequest }) {
  const root = useRoot(), { tool, options, suggestedRule: rule } = request, [sent, setSent] = useState(false), born = useRef(0)
  useEffect(() => { born.current = performance.now() }, [])
  const once = options.find(o => o.kind === 'allow_once'), no = options.find(o => o.kind === 'reject_once') ?? options.find(o => o.kind === 'reject_always')
  // The engine's own "always" would skip the app's rules, so it is only offered when there is no other way to say yes.
  const others = options.filter(o => o !== once && !o.kind.startsWith('reject') && (o.kind !== 'allow_always' || !once || o.id === 'vc:browser'))
  const reply = async (id: string) => { setSent(true); await useStore.getState().replyPermission(request, id); if (id === 'vc:always') await refreshSettings() }
  const allow = (id: string) => { if (!sent && born.current && performance.now() - born.current >= ARM) void reply(id) }
  const deny = async (tell: boolean) => {
    if (sent) return
    if (tell) useLocal.setState({ redirect: request.sessionId })
    if (no) void reply(no.id); else { setSent(true); await useStore.getState().guard(() => api.turnCancel(request.sessionId)) }
    if (tell) focusComposer()
  }
  const cmd = tool.kind === 'execute', path = tool.diff?.path ?? tool.paths[0], Icon = ICON[tool.kind] ?? ShieldQuestion
  const long = !!rule && (rule.pattern.length > 160 || rule.pattern.includes('\n'))
  const title = options.some(o => o.id === 'vc:browser') ? 'Use the browser?' : cmd ? 'Run this command?' : tool.kind === 'edit' ? 'Change this file?' : tool.kind === 'delete' ? 'Delete this file?' : tool.kind === 'fetch' ? 'Open this page?' : tool.kind === 'read' ? 'Read this file?' : 'Allow this?'
  return (
    <section className="ch-perm" tabIndex={0} aria-label={`${title} ${tool.title}. Press Enter to allow once.`}
      onKeyDown={e => { if (e.key !== 'Enter') return; if (e.repeat) e.preventDefault(); else if (e.target === e.currentTarget && once) { e.preventDefault(); allow(once.id) } }}>
      <header><Icon size={15} aria-hidden /><h3>{title}</h3></header>
      {cmd ? <Whole what="command"><pre className="ch-perm-cmd selectable" tabIndex={0}>{tool.input || tool.title}</pre></Whole> : <>
        <p className="ch-perm-what">{path ? <code title={path}>{short(path, root)}</code> : tool.title}{tool.paths.length > 1 && !tool.diff && <> and {tool.paths.slice(1).map(p => short(p, root)).join(', ')}</>}</p>
        {tool.diff ? <Whole what="change"><DiffView diff={tool.diff} /></Whole> : tool.input && <Whole what="request"><pre className="ch-perm-cmd selectable" tabIndex={0}>{tool.input}</pre></Whole>}
      </>}
      <footer>
        {once && <Button size="s" variant="primary" disabled={sent} onClick={() => allow(once.id)}>Allow once</Button>}
        {rule && <Button size="s" disabled={sent} aria-describedby={`r-${request.requestId}`} onClick={() => allow('vc:always')}>Always allow</Button>}
        {others.map(o => <Button key={o.id} size="s" disabled={sent} onClick={() => allow(o.id)}>{o.name}</Button>)}
        <Button size="s" variant="ghost" disabled={sent} onClick={() => void deny(false)}>{no ? 'Deny' : 'Stop the reply'}</Button>
        <Button size="s" variant="ghost" disabled={sent} onClick={() => void deny(true)}>Deny and tell it what to do instead</Button>
      </footer>
      {rule && <div className="ch-perm-rule" id={`r-${request.requestId}`}>Always allow saves this rule: {kindOf(rule.kind).label.toLowerCase()} {long ? 'shown below' : <code>{rule.pattern}</code>}, {rule.project ? <>only in this project (<span title={rule.project}>{folderName(rule.project)}</span>)</> : 'in every project'}.{long && <Whole what="rule"><pre className="ch-perm-cmd" tabIndex={0}>{rule.pattern}</pre></Whole>}</div>}
    </section>
  )
}

/** After a reply in Plan mode: carry it out in a mode that may change files. */
export function PlanOffer() {
  const [mode, setMode] = useState<Access>('ask'), [busy, setBusy] = useState(false), undo = useStore(s => s.settings?.capabilities?.checkpoints !== false), provider = useStore(s => s.models.find(m => m.key === s.modelKey)?.provider), note = accessNote(mode, provider, undo)
  const run = async () => { setBusy(true); if (await setAccess(mode)) await sendMessage('Go ahead with this plan.', []); setBusy(false) }
  return (
    <section className="ch-plan" aria-label="Run this plan">
      <div><b>Run this plan</b><p>{modeOf(mode).text}{note && ` ${note}`}</p></div>
      <footer><Segmented label="Permission mode for the plan" value={mode} onChange={setMode} options={[{ value: 'ask', label: modeOf('ask').label }, { value: 'edits', label: modeOf('edits').label }]} /><Button size="s" variant="primary" loading={busy} onClick={() => void run()}>Run this plan</Button></footer>
    </section>
  )
}
