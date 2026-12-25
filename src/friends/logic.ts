import type { Friend, FriendStatus } from '../lib/types'

/** What the user lets friends see. Sharing work is off until they switch it on. */
export interface Share { mood: 'online' | 'idle' | 'busy' | 'hidden'; note: string; activity: boolean; project: boolean }
export const NOTHING: Share = { mood: 'online', note: '', activity: false, project: false }
export interface Doing { kind: 'chat' | 'code'; ai: string | null; project: string | null }

/** The status that goes out, or null to look offline. Nothing about work is in it unless the user shares that. */
export function statusOf(s: Share, doing: Doing | null, since: string): FriendStatus | null {
  if (s.mood === 'hidden') return null
  const d = s.activity ? doing : null
  return { mood: s.mood, note: s.note.trim(), kind: d?.kind ?? null, ai: d?.ai ?? null, project: (s.project && d?.kind === 'code' && d.project) || null, since }
}
export const activity = (f: Friend) => (f.kind === 'code' ? `Building${f.project ? ` ${f.project}` : ''}${f.ai ? ` with ${f.ai}` : ''}` : f.kind === 'chat' ? `Chatting${f.ai ? ` with ${f.ai}` : ''}` : '')
export const MOODS = { online: 'Online', idle: 'Away', busy: 'Busy', hidden: 'Look offline' } as const
/** The one line under a friend's name. */
export const line = (f: Friend) => (f.state === 'asked' ? 'Request sent' : f.state === 'asks' ? 'Wants to be friends' : !f.online ? 'Offline' : f.note || activity(f) || MOODS[f.mood ?? 'online'])
export function howLong(since: string | null, now = Date.now()): string {
  const m = since ? Math.floor((now - Date.parse(since)) / 60_000) : NaN
  return !Number.isFinite(m) || m < 1 ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}
/** Requests first, then who is online, then the rest. */
export const order = (l: Friend[]) => { const r = (f: Friend) => (f.state === 'asks' ? 0 : f.state === 'asked' ? 3 : f.online ? 1 : 2); return [...l].sort((a, b) => r(a) - r(b) || (a.name || a.handle).localeCompare(b.name || b.handle)) }
