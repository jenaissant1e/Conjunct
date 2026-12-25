// Pure helpers for the profile page.
import { add, buckets, parseDay, type Bucket, type Day } from './usage'

/** The day with the most tokens, or null when nothing was used yet. */
export const peakDay = (days: Day[]): Day | null => days.reduce<Day | null>((m, d) => (d.total > (m?.total ?? 0) ? d : m), null)
/** Same rule as the core: letters, digits, dot, dash and underscore, 30 at most. */
export const cleanHandle = (t: string) => [...t].filter(c => /[\p{L}\p{N}._-]/u.test(c)).slice(0, 30).join('').toLowerCase()
export const duration = (ms: number) => { const s = Math.round(ms / 1000); return ms <= 0 ? '–' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` }
export const dayLabel = (d: string) => parseDay(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
/** The last year in weeks. */
export const weekly = (days: Day[]): Bucket[] => buckets(days.slice(-364)).list
/** Each week holds everything up to and including it. `days` is the whole history, so the last bar is the lifetime total. */
export function cumulative(days: Day[]): Bucket[] {
  const before = add(days.slice(0, -364)); let sum = before
  return weekly(days).map(b => { sum = add([sum, b]); return { ...b, ...sum, long: `Up to the ${b.long.replace(/^Week/, 'week')}` } })
}
