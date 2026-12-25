import type { Helper, SessionMeta, ToolCall, TurnEvent } from '../lib/types'

/** What the AI of one chat does right now, kept from the live events. */
export interface Now { since: number; step: string; kind: 'think' | 'write' | 'tool' }
const short = (t: ToolCall) => { const f = (t.diff?.path ?? t.paths[0])?.split(/[\\/]/).pop(); return t.kind === 'execute' ? `Runs ${(t.title || t.input || 'a command').split('\n')[0]}` : t.kind === 'edit' ? `Edits ${f ?? 'a file'}` : t.kind === 'read' ? `Reads ${f ?? 'a file'}` : t.kind === 'search' ? 'Searches the project' : t.kind === 'fetch' ? 'Opens a page' : t.title || 'Uses a tool' }
export function follow(old: Now | undefined, e: TurnEvent, at: number): Now | undefined {
  if (e.type === 'end') return undefined
  const since = old?.since ?? at
  if (e.type === 'thinking') return old?.kind === 'think' ? old : { since, step: 'Thinking', kind: 'think' }
  if (e.type === 'text') return old?.kind === 'write' ? old : { since, step: 'Writing', kind: 'write' }
  if (e.type === 'tool') { const step = short(e.tool).slice(0, 120); return old?.step === step ? old : { since, step, kind: 'tool' } }
  return old ?? { since, step: 'Working', kind: 'think' }
}
export interface Card { s: SessionMeta; now?: Now; helpers: Helper[] }
export interface Board { needs: Card[]; works: Card[]; done: Card[] }
/** Who waits for the user, who works, and what was finished in the last day. */
export function board(sessions: SessionMeta[], busy: Record<string, boolean>, asks: Set<string>, now: Record<string, Now>, helpers: Record<string, Helper[]>, at: number): Board {
  const out: Board = { needs: [], works: [], done: [] }
  for (const s of sessions) {
    if (s.archived || s.partnerOf) continue
    const c = { s, now: now[s.id], helpers: helpers[s.id] ?? [] }, active = c.helpers.some(h => h.state === 'working' || h.state === 'waiting')
    if (asks.has(s.id)) out.needs.push(c); else if (busy[s.id] || active) out.works.push(c); else if (s.messageCount > 0 && at - s.updatedAt < 86_400_000) out.done.push(c)
  }
  out.works.sort((a, b) => (a.now?.since ?? 0) - (b.now?.since ?? 0)); out.done.sort((a, b) => b.s.updatedAt - a.s.updatedAt)
  return out
}
