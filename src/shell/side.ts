// What the sidebar remembers and works out. No screen parts here.
import { create } from 'zustand'
import type { SessionMeta } from '../lib/types'

export const SIDE_MIN = 220, SIDE_MAX = 480, SIDE_DEFAULT = 264
export const clampSide = (n: number) => (Number.isFinite(n) ? Math.round(Math.max(SIDE_MIN, Math.min(SIDE_MAX, n))) : SIDE_DEFAULT)

/** Conversations by age, newest group first; empty groups are left out. */
export function group(list: SessionMeta[], now = new Date()): [string, SessionMeta[]][] {
  const back = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime(), t0 = back(0), t1 = back(1), t7 = back(6)
  const g: Record<string, SessionMeta[]> = { Pinned: [], Today: [], Yesterday: [], 'This week': [], Earlier: [] }
  for (const s of list) (s.pinned ? g.Pinned : s.updatedAt >= t0 ? g.Today : s.updatedAt >= t1 ? g.Yesterday : s.updatedAt >= t7 ? g['This week'] : g.Earlier).push(s)
  return Object.entries(g).filter(([, l]) => l.length)
}

export interface Press { id: string; x: number; y: number }
/** The row a click is for. A reply that ends can move rows between pressing and letting go, so what was pressed counts, not what is there by then. */
export function clicked(press: Press | null, under: string | null, e: { detail: number; clientX: number; clientY: number }): string | null {
  if (e.detail === 0) return under                                    // Enter or Space on a focused row
  return press && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 6 ? press.id : null
}

const KEY = 'vc.sections'
const readClosed = (): Record<string, boolean> => {
  try { const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}'); return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter((e): e is [string, boolean] => typeof e[1] === 'boolean')) : {} } catch { return {} }
}
/** Sections folded by the user; `Prompt library` starts folded. */
export const useSections = create<{ closed: Record<string, boolean> }>(() => ({ closed: { 'Prompt library': true, ...readClosed() } }))
export function toggleSection(name: string) {
  const { closed } = useSections.getState(), next = { ...closed, [name]: !closed[name] }
  useSections.setState({ closed: next }); localStorage.setItem(KEY, JSON.stringify(next))
}

/** The conversation under the pointer or the keyboard. Only the Context section listens. */
export const useHover = create<{ id: string | null }>(() => ({ id: null }))
export const hover = (id: string | null) => { if (useHover.getState().id !== id) useHover.setState({ id }) }

/** Ticks once a minute, for “5m” and for the day the groups are counted from. */
export const useClock = create<{ now: number }>(() => ({ now: Date.now() }))
export function startClock() { const t = setInterval(() => useClock.setState({ now: Date.now() }), 60_000); return () => clearInterval(t) }

export interface Last { id: string | null; space: 'chat' | 'code' }
const LAST = 'vc.last'
export const readLast = (): Last | null => {
  try { const v: unknown = JSON.parse(localStorage.getItem(LAST) ?? 'null'); return v && typeof v === 'object' && 'id' in v && 'space' in v && (v.id === null || typeof v.id === 'string') && (v.space === 'chat' || v.space === 'code') ? { id: v.id, space: v.space } : null } catch { return null }
}
export const writeLast = (l: Last) => localStorage.setItem(LAST, JSON.stringify(l))
