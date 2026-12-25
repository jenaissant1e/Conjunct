import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Check, ChevronDown, TriangleAlert } from 'lucide-react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { AgentsReport, ConfigWarning, OpenCodeAgent, SessionMeta } from '../lib/types'
import { cx, Popover } from '../ui'
import { useLocal } from './local'
import { agentModelNote, findAgents, fsTouchesRoot, groupAgents, resolveSelectedAgent, showAgentSelector } from './logic/composerControls'

function AgentRow({ agent, checked, onPick }: { agent: OpenCodeAgent; checked: boolean; onPick: (id: string) => void }) {
  const note = agentModelNote(agent)
  return (
    <button type="button" role="radio" aria-checked={checked} data-pop-row className="ch-opt" onClick={() => onPick(agent.id)}>
      <span>
        <b>{agent.name}</b>
        {agent.description && <small>{agent.description}</small>}
        {note && <small className="ch-agent-model">{note}</small>}
      </span>
      {checked && <Check size={14} aria-hidden />}
    </button>
  )
}

function AgentList({ agents, warnings, defaultAgent, activeId, onPick, close }: { agents: OpenCodeAgent[]; warnings: ConfigWarning[]; defaultAgent?: string; activeId: string | null; onPick: (id: string | null) => void; close: () => void }) {
  const listRef = useRef<HTMLDivElement>(null), [query, setQuery] = useState('')
  useEffect(() => {
    const t = requestAnimationFrame(() => {
      const el = listRef.current
      if (!el) return
      ;(el.querySelector<HTMLElement>('input') ?? el.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? el.querySelector<HTMLElement>('[data-pop-row]') ?? el).focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(t)
  }, [])
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') { e.preventDefault(); close(); return }
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-pop-row]') ?? [])]
    if (!rows.length || (e.target instanceof HTMLInputElement && (e.key === 'Home' || e.key === 'End'))) return
    const i = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); rows[(i + 1) % rows.length].focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); rows[(i <= 0 ? rows.length : i) - 1].focus() }
    else if (e.key === 'Home') { e.preventDefault(); rows[0].focus() }
    else if (e.key === 'End') { e.preventDefault(); rows[rows.length - 1].focus() }
  }
  const { builtin, project, global, helpers } = groupAgents(findAgents(agents, query)), own = agents.find(a => a.id === defaultAgent)
  const none = query.trim() !== '' && !builtin.length && !project.length && !global.length && !helpers.length
  const openWarning = (path: string) => { close(); useStore.getState().openFile(path) }
  return (
    <div ref={listRef} className="ui-list" tabIndex={-1} onKeyDown={onKeyDown}>
      {agents.length > 7 && <input className="ch-agent-find" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={`Search ${agents.length} agents`} aria-label="Search agents" />}
      {warnings.map((w, i) => w.path ? (
        <button key={`${w.path}-${i}`} type="button" data-pop-row className="ch-rules-warn is-clickable" onClick={() => openWarning(w.path)}>
          <TriangleAlert size={15} aria-hidden />
          <span><b>{w.rel || 'Config warning'}</b><small>{w.message}</small></span>
        </button>
      ) : (
        <div key={i} className="ch-rules-warn" role="alert">
          <TriangleAlert size={15} aria-hidden />
          <span><b>{w.rel || 'Config warning'}</b><small>{w.message}</small></span>
        </div>
      ))}
      <div role="radiogroup" aria-label="Agent">
        {!query.trim() && <button type="button" role="radio" aria-checked={activeId === null} data-pop-row className="ch-opt" onClick={() => onPick(null)}>
          <span><b>Default</b><small>{own ? `${own.name}, as this folder's settings say` : "Conjunct's built-in mode and rules"}</small></span>
          {activeId === null && <Check size={14} aria-hidden />}
        </button>}
        {builtin.map(a => <AgentRow key={a.id} agent={a} checked={activeId === a.id} onPick={id => onPick(id)} />)}
        {project.length > 0 && <>
          <div className="ch-models-group">Project</div>
          {project.map(a => <AgentRow key={a.id} agent={a} checked={activeId === a.id} onPick={id => onPick(id)} />)}
        </>}
        {global.length > 0 && <>
          <div className="ch-models-group">Global</div>
          {global.map(a => <AgentRow key={a.id} agent={a} checked={activeId === a.id} onPick={id => onPick(id)} />)}
        </>}
      </div>
      {helpers.length > 0 && <>
        <div className="ch-models-group">Helpers, called by other agents</div>
        {helpers.map(a => <div key={a.id} className="ch-opt ch-agent-helper"><span><b>{a.name}</b>{a.description && <small>{a.description}</small>}</span></div>)}
      </>}
      {none && <p className="ch-models-none">No agent matches that.</p>}
    </div>
  )
}

export function AgentPicker({ root, sessionId, sessionAgent }: { root: string; sessionId?: string; sessionAgent?: string }) {
  const newAgent = useLocal(s => s.newAgent)
  const selectedId = sessionId ? (sessionAgent ?? null) : newAgent
  const [state, setState] = useState<{ root: string; report: AgentsReport | null }>({ root: '', report: null })
  const [open, setOpen] = useState(false)
  const seq = useRef(0), mounted = useRef(true), knownPaths = useRef<string[]>([]), warned = useRef<string | null>(null), checkedRoot = useRef<string | null>(null)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setOpen(false); knownPaths.current = [] }, [root])

  const refresh = useCallback(async () => {
    const id = ++seq.current
    try {
      const next = await api.agentsList(root)
      if (!mounted.current || id !== seq.current) return
      knownPaths.current = [...next.agents.map(a => a.path ?? ''), ...next.warnings.map(w => w.path)]
      setState({ root, report: next })
    } catch { /* keep last known agents report for this root */ }
  }, [root])

  useEffect(() => {
    void refresh()
    let on = true, offFs: (() => void) | undefined, offTurn: (() => void) | undefined
    events.fs(e => { if (fsTouchesRoot(e, root, knownPaths.current)) void refresh() }).then(f => { if (on) offFs = f; else f() }, () => {})
    events.turn(e => { if (e.type === 'end') void refresh() }).then(f => { if (on) offTurn = f; else f() }, () => {})
    const onFocus = () => void refresh()
    addEventListener('focus', onFocus)
    return () => { on = false; offFs?.(); offTurn?.(); removeEventListener('focus', onFocus) }
  }, [root, refresh])

  const applyAgent = useCallback(async (nextId: string | null) => {
    if (!sessionId) { useLocal.setState({ newAgent: nextId }); return }
    const st = useStore.getState()
    if (nextId !== null) { await st.patchSession(sessionId, { agent: nextId }); return }
    const m = await st.guard(() => api.sessionUpdate(sessionId, { agent: null }))
    if (!m) return
    useStore.setState(x => {
      const apply = <X extends SessionMeta>(item: X): X => {
        const next = { ...item, ...m }
        if (m.agent === undefined) delete next.agent
        return next
      }
      return {
        session: x.session?.id === sessionId ? apply(x.session) : x.session,
        side: x.side?.id === sessionId ? apply(x.side) : x.side,
        sessions: [apply(m), ...x.sessions.filter(item => item.id !== m.id)].sort((a, b) => b.updatedAt - a.updatedAt),
      }
    })
  }, [sessionId])

  const report = state.root === root ? state.report : null
  const agents = report?.agents ?? [], warnings = report?.warnings ?? []
  const { selected, missingId } = resolveSelectedAgent(selectedId, agents)

  useEffect(() => {
    if (!report) return
    if (!missingId) { checkedRoot.current = root; warned.current = null; return }
    if (!sessionId && checkedRoot.current !== null && checkedRoot.current !== root) {
      checkedRoot.current = root
      warned.current = null
      useLocal.setState({ newAgent: null })
      return
    }
    checkedRoot.current = root
    const key = `${root}|${sessionId ?? 'new'}|${missingId}`
    if (warned.current === key) return
    warned.current = key
    useStore.getState().toast(`Agent "${missingId}" is no longer available. Using Default.`, 'info')
    if (!sessionId) useLocal.setState({ newAgent: null })
    else void applyAgent(null)
  }, [report, missingId, root, sessionId, applyAgent])

  if (!showAgentSelector({ code: true, root, provider: 'opencode' })) return null

  const own = agents.find(a => a.id === report?.defaultAgent)
  const label = selected ? selected.name : own ? own.name : 'Default'
  const activeId = report ? (selected?.id ?? null) : (selectedId?.trim() || null)

  return (
    <Popover side="top" className="ch-agent-pop" label="Agent" open={open} onOpenChange={o => { setOpen(o); if (o) void refresh() }} trigger={
      <button type="button" className={cx('ch-tool-btn', selected && 'is-on', warnings.length > 0 && 'is-warn')} aria-label={`Agent: ${label}. Change`} title={`Agent: ${label}`}
        onKeyDown={e => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setOpen(true); void refresh() } }}>
        <Bot size={14} aria-hidden />
        <span className="ch-hide-tight ch-agent-label">{label}</span>
        <ChevronDown size={12} aria-hidden className="ch-hide-tight" />
      </button>
    }>
      {close => <AgentList agents={agents} warnings={warnings} defaultAgent={report?.defaultAgent} activeId={activeId} onPick={id => { close(); void applyAgent(id) }} close={close} />}
    </Popover>
  )
}
