import { create } from 'zustand'
import { events } from '../lib/api'
import { follow, type Now } from './logic'

export const useNows = create<{ by: Record<string, Now> }>(() => ({ by: {} }))
let on = false
export function watchCrew() { if (on) return; on = true; void events.turn(e => { const by = useNows.getState().by, n = follow(by[e.sessionId], e, Date.now()); if (n === by[e.sessionId]) return; const next = { ...by }; if (n) next[e.sessionId] = n; else delete next[e.sessionId]; useNows.setState({ by: next }) }) }
