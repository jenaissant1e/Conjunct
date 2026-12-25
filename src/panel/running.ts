// Everything working right now, in any session, and what finished since the app started.
import { create } from 'zustand'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Message, TurnEvent } from '../lib/types'
import { finishedJobs, runningJobs, type R, type Reply } from './jobs'

export const useRuns = create<R>(() => ({ steps: {}, replies: [], runs: [], autos: [], since: Date.now() }))

export const clearFinished = () => useRuns.setState({ replies: [], since: Date.now() })
export function useJobs() {
  const busy = useStore(s => s.busy), sessions = useStore(s => s.sessions), permissions = useStore(s => s.permissions), r = useRuns()
  return { running: runningJobs({ busy, sessions, permissions }, r), finished: finishedJobs(sessions, r) }
}
export function useRunningCount() { const busy = useStore(s => s.busy), sessions = useStore(s => s.sessions), permissions = useStore(s => s.permissions), r = useRuns(); return runningJobs({ busy, sessions, permissions }, r).length }

const setStep = (id: string, text: string) => { const old = useRuns.getState().steps[id]; if (old?.text !== text) useRuns.setState(s => ({ steps: { ...s.steps, [id]: { at: old?.at ?? Date.now(), text } } })) }
function onTurn(e: TurnEvent) {
  if (e.type === 'text') setStep(e.sessionId, 'Writing')
  else if (e.type === 'thinking') setStep(e.sessionId, 'Thinking')
  else if (e.type === 'tool') setStep(e.sessionId, e.tool.title || e.tool.diff?.path || e.tool.paths[0] || 'Using a tool')
  else if (e.type === 'end') finish(e.sessionId, e.message)
}
function finish(sessionId: string, m: Message) {
  const status: Reply['status'] = m.status === 'error' || m.status === 'cancelled' ? m.status : m.error ? 'error' : 'done', end = Date.now()
  useRuns.setState(s => { const { [sessionId]: step, ...steps } = s.steps
    return { steps, replies: [{ key: m.id, sessionId, title: useStore.getState().sessions.find(x => x.id === sessionId || x.partner === sessionId)?.title || 'New session', status, brand: m.brand, error: m.error, startedAt: step?.at ?? m.createdAt, endedAt: end }, ...s.replies.filter(r => r.key !== m.id)].slice(0, 300) } })
}
let again = false, reading = false
async function readRuns() {
  if (reading) { again = true; return }
  reading = true
  try { const [autos, runs] = await Promise.all([api.automationsList(), api.automationHistory()]); useRuns.setState({ autos, runs }) }
  catch { /* the Automations screen shows the reason */ }
  reading = false; if (again) { again = false; void readRuns() }
}
let started = false
export function startRuns() {
  if (started) return
  started = true
  void events.turn(onTurn).catch(() => undefined); void events.automations(() => void readRuns()).catch(() => undefined); void readRuns()
  useStore.subscribe((s, p) => {
    if (s.busy === p.busy) return
    const { steps } = useRuns.getState(), on = Object.keys(s.busy).filter(id => s.busy[id]), next = Object.fromEntries(on.map(id => [id, steps[id] ?? { at: Date.now(), text: 'Starting' }]))
    if (on.some(id => !steps[id]) || Object.keys(steps).some(id => !s.busy[id])) useRuns.setState({ steps: next })
  })
}
