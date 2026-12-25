// Back and forward through the places you visited, like a browser. Lives for this run only.
import { create } from 'zustand'
import { useStore, type View } from '../lib/store'
import type { Space } from '../lib/types'
export interface Place { space: Space; view: View; session: string | null }
export interface Trail { past: Place[]; now: Place | null; next: Place[] }
export const samePlace = (a: Place | null, b: Place | null) => !!a && !!b && a.space === b.space && a.view === b.view && a.session === b.session
export const visit = (t: Trail, p: Place): Trail => samePlace(t.now, p) ? t : { past: t.now ? [...t.past, t.now].slice(-60) : t.past, now: p, next: [] }
/** One step, skipping places that no longer exist. Null when there is nowhere to go. */
export function step(t: Trail, d: 'back' | 'forward', exists: (p: Place) => boolean): Trail | null {
  const from = d === 'back' ? [...t.past].reverse() : t.next, i = from.findIndex(p => exists(p) && !samePlace(p, t.now))
  if (i < 0) return null
  const rest = from.slice(i + 1), here = t.now ? [t.now] : []
  return d === 'back' ? { past: rest.reverse(), now: from[i], next: [...here, ...t.next] } : { past: [...t.past, ...here], now: from[i], next: rest }
}
export const useTrail = create<Trail>(() => ({ past: [], now: null, next: [] }))
const work = (v: View) => v === 'home' || v === 'session'
const place = (s: ReturnType<typeof useStore.getState>): Place => ({ space: s.space, view: s.view, session: work(s.view) ? (s.view === 'session' ? s.session?.id ?? null : null) : null })
const exists = (p: Place) => p.view !== 'session' || useStore.getState().sessions.some(s => s.id === p.session)
export const canGo = (t: Trail, d: 'back' | 'forward') => !!step(t, d, exists)
let moving = false
export async function go(d: 'back' | 'forward') {
  if (moving) return
  const t = step(useTrail.getState(), d, exists); if (!t?.now) return
  moving = true
  try {
    const p = t.now, s = useStore.getState()
    if (p.view === 'session' && p.session) { if (s.session?.id === p.session) s.setView('session'); else await s.openSession(p.session) }
    else if (p.view === 'home') { s.newSession(p.space) }
    else { if (s.space !== p.space) s.setSpace(p.space); useStore.getState().setView(p.view) }
    // Opening can fail (a deleted file, for one); then the trail stays where the screen is.
    if (samePlace(place(useStore.getState()), p)) useTrail.setState(t)
  } finally { moving = false }
}
export function startTrail() {
  const note = () => { const s = useStore.getState(); if (!moving && s.ready) useTrail.setState(t => visit(t, place(s))) }
  note(); return useStore.subscribe(note)
}
