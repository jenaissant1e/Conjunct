import type { UsageStats } from '../lib/types'
import { parseDay } from '../tools/usage'

/** The year to look back on: the last one in January, otherwise the running one. */
export const yearOf = (now = new Date()) => (now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear())
export interface Year { year: number; tokens: number; days: number; months: number[]; best: { date: string; total: number } | null; month: number; weekday: number; streak: number; ai: { name: string; share: number; days: number } | null; ais: number }
export function yearIn(u: UsageStats, year: number): Year | null {
  const l = u.days.filter(d => d.date.startsWith(`${year}-`)), used = l.filter(d => d.total > 0); if (!used.length) return null
  const months = Array<number>(12).fill(0), week = Array<number>(7).fill(0), top = new Map<string, number>(); let run = 0, streak = 0, tokens = 0
  for (const d of l) { months[+d.date.slice(5, 7) - 1] += d.total; tokens += d.total; if (d.total > 0) { run++; streak = Math.max(streak, run); week[parseDay(d.date).getDay()] += d.total; if (d.topModel) top.set(d.topModel, (top.get(d.topModel) ?? 0) + 1) } else run = 0 }
  const most = (a: number[]) => a.indexOf(Math.max(...a)), fav = [...top].sort((a, b) => b[1] - a[1])[0], best = used.reduce((m, d) => (d.total > m.total ? d : m))
  return { year, tokens, days: used.length, months, best: { date: best.date, total: best.total }, month: most(months), weekday: most(week), streak, ai: fav ? { name: u.byModel.find(m => m.modelKey === fav[0])?.name ?? fav[0], share: Math.round(fav[1] / used.length * 100), days: fav[1] } : null, ais: top.size }
}
export interface Badge { id: string; name: string; text: string; have: number; need: number }
const step = (id: string, name: string, text: string, have: number, need: number): Badge => ({ id, name, text, have: Math.min(have, need), need })
/** Won with the whole history, so nothing is ever taken away. */
export function badges(u: UsageStats): Badge[] {
  const days = u.days.filter(d => d.total > 0).length, ais = u.byModel.filter(m => m.total > 0).length, code = u.bySpace.find(s => s.space === 'code')?.total ?? 0, minutes = u.longestMs / 60_000
  return [
    step('first', 'First words', 'Have your first chat', u.totalSessions, 1), step('hundred', 'Regular', 'Start 100 chats', u.totalSessions, 100), step('thousand', 'Never done', 'Start 1,000 chats', u.totalSessions, 1000),
    step('week', 'Warm streak', 'Use an AI 7 days in a row', u.longestStreak, 7), step('month', 'On fire', '30 days in a row', u.longestStreak, 30), step('season', 'Unstoppable', '100 days in a row', u.longestStreak, 100),
    step('days', 'Part of the furniture', 'Be active on 200 days', days, 200), step('three', 'Good company', 'Use 3 different AIs', ais, 3), step('ten', 'Collector', 'Use 10 different AIs', ais, 10),
    step('million', 'First million', 'Reach 1 million tokens', u.total.total, 1e6), step('hundredm', 'Heavy lifting', 'Reach 100 million tokens', u.total.total, 1e8), step('billion', 'Billionaire', 'Reach 1 billion tokens', u.total.total, 1e9),
    step('builder', 'Builder', 'Use 10 million tokens in Code', code, 1e7), step('long', 'Deep work', 'Let one task run for 30 minutes', minutes, 30),
  ]
}
export const won = (b: Badge) => b.have >= b.need
