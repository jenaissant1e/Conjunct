import { useCallback, useEffect, useRef, useState } from 'react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Automation, AutomationRun } from '../lib/types'

export const text = (e: unknown) => (e instanceof Error ? e.message : String(e))
const S = () => useStore.getState()

/** The list and its history, kept up to date by the core's own event. */
export function useAutomations() {
  const [list, setList] = useState<Automation[] | null>(null), [runs, setRuns] = useState<AutomationRun[]>([]), [error, setError] = useState(''), turn = useRef(0)
  const load = useCallback(async () => {
    const mine = ++turn.current
    try {
      const [l, r] = await Promise.all([api.automationsList(), api.automationHistory()])
      if (mine === turn.current) { setList(l); setRuns(r); setError('') }
    } catch (e) { if (mine === turn.current) setError(text(e)) }
  }, [])
  useEffect(() => {
    void load()
    const off = events.automations(() => {
      void load()
      // Runs make sessions the sidebar doesn't know yet.
      void api.sessionsList().then(sessions => useStore.setState({ sessions }), () => undefined)
    })
    return () => { turn.current++; void off.then(f => f()) }
  }, [load])
  return { list, runs, error, load }
}

/** Re-renders now and then, so "Today" and running times stay true. */
export function useNow(every: number) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t) }, [every])
  return now
}

export async function openRun(r: AutomationRun) {
  if (!r.sessionId) return
  await S().openSession(r.sessionId)
  const s = S().session
  // The reply was started by the core, so this window has not marked the session as busy.
  if (s?.id === r.sessionId && s.messages.some(m => m.status === 'streaming')) useStore.setState(x => ({ busy: { ...x.busy, [s.id]: true } }))
}

/* Pausing really switches the automations off in the core; this only remembers which ones to switch on again. */
const PAUSED = 'vc.automations.paused'
const readPaused = (): string[] => { try { const l: unknown = JSON.parse(localStorage.getItem(PAUSED) ?? '[]'); return Array.isArray(l) ? l.filter(x => typeof x === 'string') : [] } catch { return [] } }
const writePaused = (l: string[]) => (l.length ? localStorage.setItem(PAUSED, JSON.stringify(l)) : localStorage.removeItem(PAUSED))
export const pausedIn = (list: Automation[]) => { const ids = readPaused(); return list.filter(a => !a.enabled && ids.includes(a.id)) }
export const forgetPaused = (id: string) => writePaused(readPaused().filter(x => x !== id))
export async function pauseAll(list: Automation[]) {
  const on = list.filter(a => a.enabled)
  writePaused([...new Set([...pausedIn(list), ...on].map(a => a.id))])
  for (const a of on) { try { await api.automationSave({ ...a, enabled: false }) } catch (e) { forgetPaused(a.id); S().toast(`${a.name} is still on: ${text(e)}`, 'error') } }
}
export async function resumeAll(list: Automation[]) {
  for (const a of pausedIn(list)) {
    try { await api.automationSave({ ...a, enabled: true }) } catch (e) { S().toast(`${a.name} stays off: ${text(e)}`, 'error') }
    forgetPaused(a.id)
  }
}
