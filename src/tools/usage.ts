// Pure helpers for the usage screen.
import type { Quota, Tokens, UsageRow, UsageStats } from '../lib/types'
export type Day = UsageStats['days'][number]

export function short(n: number): string {
  if (n < 1000) return String(Math.round(n))
  for (const [d, u] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) if (n >= d * 0.9995) { const v = n / d; return `${v >= 99.95 ? Math.round(v) : +v.toFixed(1)}${u}` }
  return String(n)
}
export const full = (n: number) => Math.round(n).toLocaleString('en-US')
export const secs = (ms: number) => (ms <= 0 ? '–' : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`)
export const plural = (n: number, one: string, many = `${one}s`) => `${full(n)} ${n === 1 ? one : many}`
export const parseDay = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const ZERO: UsageRow = { input: 0, output: 0, thinking: 0, cached: 0, total: 0, turns: 0, avgMs: 0 }
export interface Cell { date: string; day: Day; level: 0 | 1 | 2 | 3 | 4; future: boolean }
/** Week columns, Sunday first, ending with the week of `today`. */
export function calendar(days: Day[], today: Date, weeks = 53): { cols: Cell[][]; months: { col: number; label: string }[]; cuts: number[] } {
  const by = new Map(days.map(d => [d.date, d])), start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay() - (weeks - 1) * 7)
  const dates = Array.from({ length: weeks * 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)), last = isoDay(today)
  const used = dates.map(d => by.get(isoDay(d))?.total ?? 0).filter(n => n > 0).sort((a, b) => a - b), cut = (q: number) => used[Math.min(used.length - 1, Math.floor(used.length * q))] ?? 0, cuts = [cut(0.25), cut(0.5), cut(0.75)]
  const cells = dates.map((d): Cell => { const date = isoDay(d), day = by.get(date) ?? { ...ZERO, date }, n = day.total; return { date, day, future: date > last, level: n <= 0 ? 0 : n < cuts[0] ? 1 : n < cuts[1] ? 2 : n < cuts[2] ? 3 : 4 } })
  const cols = Array.from({ length: weeks }, (_, w) => cells.slice(w * 7, w * 7 + 7)), months: { col: number; label: string }[] = []
  cols.forEach((c, col) => { const first = c.find(x => x.date.endsWith('-01')); if (first && (!months.length || col - months[months.length - 1].col > 2) && col < weeks - 1) months.push({ col, label: parseDay(first.date).toLocaleDateString(undefined, { month: 'short' }) }) })
  return { cols, months, cuts }
}

export interface Bucket extends UsageRow { key: string; label: string; long: string }
export function add(rows: UsageRow[]): UsageRow {
  const r = { ...ZERO }; let ms = 0
  for (const x of rows) { r.input += x.input; r.output += x.output; r.thinking += x.thinking; r.cached += x.cached; r.total += x.total; r.turns += x.turns; ms += x.avgMs * x.turns }
  r.avgMs = r.turns ? ms / r.turns : 0
  return r
}
/** Days for short ranges, weeks up to about a year, months beyond. */
export function buckets(days: Day[]): { unit: 'day' | 'week' | 'month'; list: Bucket[] } {
  const first = days.findIndex(d => d.turns > 0 || d.total > 0), use = days.length > 370 ? days.slice(Math.max(0, first)) : days, unit = use.length <= 45 ? 'day' : use.length <= 380 ? 'week' : 'month', groups = new Map<string, Day[]>()
  for (const d of use) { const t = parseDay(d.date), key = unit === 'day' ? d.date : unit === 'month' ? d.date.slice(0, 7) : isoDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - t.getDay())); let g = groups.get(key); if (!g) groups.set(key, (g = [])); g.push(d) }
  const list = [...groups].map(([key, g]) => {
    const t = parseDay(unit === 'month' ? `${key}-01` : key), dm: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }
    return { ...add(g), key, label: t.toLocaleDateString(undefined, unit === 'month' ? { month: 'short', year: '2-digit' } : dm), long: unit === 'day' ? t.toLocaleDateString(undefined, { weekday: 'long', ...dm }) : unit === 'week' ? `Week of ${t.toLocaleDateString(undefined, dm)}` : t.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) }
  })
  return { unit, list }
}
/** Round axis steps: 0 to at least `max`, in 1/2/2.5/5 steps. */
export function ticks(max: number, count = 3): number[] {
  if (max <= 0) return [0, 1]
  const raw = max / count, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw)!
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step)
}
export const KINDS: { key: keyof Omit<Tokens, 'total'>; label: string; hint: string }[] = [
  { key: 'input', label: 'Input', hint: 'What was sent to the AI' }, { key: 'output', label: 'Output', hint: 'What it wrote' }, { key: 'thinking', label: 'Thinking', hint: 'Reasoning before the answer' }, { key: 'cached', label: 'Cached', hint: 'Context reused from earlier turns' },
]
export function countdown(at: number, now: number): string {
  const m = Math.ceil((at - now) / 60_000)
  if (m <= 0) return 'Resetting now'
  if (m < 60) return `Resets in ${m} min`
  if (m < 48 * 60) return `Resets in ${Math.floor(m / 60)} h ${m % 60} min`
  const h = Math.floor((m % 1440) / 60)
  return `Resets in ${Math.floor(m / 1440)} days${h ? ` ${h} h` : ''}`
}
export interface Plan { provider: Quota['provider']; groups: { name: string; limits: Quota[] }[] }
const ORDER = { '5h': 0, week: 1, month: 2, other: 3 }
export function plans(q: Quota[]): Plan[] {
  const out: Plan[] = []
  for (const x of q) {
    let p = out.find(y => y.provider === x.provider); if (!p) out.push((p = { provider: x.provider, groups: [] }))
    let g = p.groups.find(y => y.name === x.group); if (!g) p.groups.push((g = { name: x.group, limits: [] }))
    g.limits.push(x)
  }
  out.forEach(p => p.groups.forEach(g => g.limits.sort((a, b) => ORDER[a.window] - ORDER[b.window])))
  return out
}
