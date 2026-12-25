// What counts as a background task. Pure, so it is unit tested.
import type { Automation, AutomationRun, Brand, PermissionRequest, SessionMeta } from '../lib/types'

export interface Step { at: number; text: string }
export interface Reply { key: string; sessionId: string; title: string; status: 'done' | 'error' | 'cancelled'; brand?: Brand; error?: string; startedAt: number; endedAt: number }
export interface R { steps: Record<string, Step>; replies: Reply[]; runs: AutomationRun[]; autos: Automation[]; since: number }

export interface Job { key: string; title: string; project?: string; brand?: Brand; sessionId?: string; runId?: string; startedAt: number; endedAt?: number; step: string; waiting: boolean; status: 'running' | Reply['status'] }
interface Now { busy: Record<string, boolean>; sessions: SessionMeta[]; permissions: PermissionRequest[] }
const folder = (p?: string) => p?.split(/[\\/]/).filter(Boolean).pop()
const live = (r: AutomationRun) => r.status === 'running' || r.status === 'waiting'
/** An automation and the reply it drives are one job, not two. */
export function runningJobs({ busy, sessions, permissions }: Now, { steps, runs, autos }: Pick<R, 'steps' | 'runs' | 'autos'>): Job[] {
  const by = new Map(sessions.map(s => [s.id, s])), asks = new Set(permissions.map(p => p.sessionId)), active = runs.filter(live), driven = new Set(active.map(r => r.sessionId))
  const jobs: Job[] = active.map(r => {
    const a = autos.find(x => x.id === r.automationId), s = r.sessionId ? by.get(r.sessionId) : undefined, waiting = r.status === 'waiting' || !!r.sessionId && asks.has(r.sessionId)
    return { key: r.id, runId: r.id, sessionId: r.sessionId, title: a?.name ?? s?.title ?? 'Automation', project: folder(a?.project ?? s?.project), brand: s?.brand, startedAt: r.startedAt, step: (r.sessionId && steps[r.sessionId]?.text) || r.reason, waiting, status: 'running' }
  })
  for (const id of Object.keys(busy)) if (busy[id] && !driven.has(id)) {
    const s = by.get(id), t = steps[id]
    jobs.push({ key: id, sessionId: id, title: s?.title || 'New session', project: folder(s?.project), brand: s?.brand, startedAt: t?.at ?? Date.now(), step: t?.text ?? 'Starting', waiting: asks.has(id), status: 'running' })
  }
  return jobs.sort((a, b) => Number(b.waiting) - Number(a.waiting) || b.startedAt - a.startedAt)
}
export function finishedJobs(sessions: SessionMeta[], { replies, runs, autos, since }: Pick<R, 'replies' | 'runs' | 'autos' | 'since'>): Job[] {
  const by = new Map(sessions.map(s => [s.id, s]))
  const ended = runs.filter(r => !live(r) && r.status !== 'skipped' && r.endedAt !== undefined && r.endedAt >= since)
  const jobs: Job[] = ended.map(r => {
    const a = autos.find(x => x.id === r.automationId), s = r.sessionId ? by.get(r.sessionId) : undefined, status = r.status as Reply['status']
    return { key: r.id, runId: r.id, sessionId: r.sessionId, title: a?.name ?? s?.title ?? 'Automation', project: folder(a?.project ?? s?.project), brand: s?.brand, startedAt: r.startedAt, endedAt: r.endedAt, step: status === 'error' ? r.detail ?? 'Failed' : '', waiting: false, status }
  })
  const own = replies.filter(x => !runs.some(r => r.sessionId === x.sessionId && r.startedAt <= x.endedAt && (r.endedAt === undefined || x.startedAt <= r.endedAt)))
  for (const r of own) { const s = by.get(r.sessionId); jobs.push({ key: r.key, sessionId: r.sessionId, title: s?.title || r.title, project: folder(s?.project), brand: r.brand ?? s?.brand, startedAt: r.startedAt, endedAt: r.endedAt, step: r.status === 'error' ? r.error ?? 'Failed' : '', waiting: false, status: r.status }) }
  return jobs.sort((a, b) => b.endedAt! - a.endedAt!)
}
