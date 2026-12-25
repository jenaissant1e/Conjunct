import { expect, test } from 'bun:test'
import type { UsageStats } from '../lib/types'
import { badges, won, yearIn, yearOf } from './logic'

const row = (total: number) => ({ input: 0, output: 0, cached: 0, total } as unknown as UsageStats['total'])
const day = (date: string, total: number, topModel?: string) => ({ ...row(total), date, topModel })
const u = { days: [day('2025-12-31', 999, 'x'), day('2026-03-02', 10, 'a'), day('2026-03-03', 50, 'a'), day('2026-03-04', 0), day('2026-07-06', 20, 'b')], byModel: [{ ...row(60), modelKey: 'a', name: 'Alpha', brand: 'api', provider: 'opencode' }], byProvider: [], bySpace: [{ ...row(5), space: 'code' }], total: row(2e6), today: row(0), totalSessions: 3, streak: 1, longestStreak: 7, longestMs: 60_000 } as unknown as UsageStats
test('only counts the chosen year', () => { const y = yearIn(u, 2026)!; expect(y).toMatchObject({ tokens: 80, days: 3, month: 2, weekday: 2, streak: 2, ais: 2, ai: { name: 'Alpha', share: 67, days: 2 } }); expect(y.best).toEqual({ date: '2026-03-03', total: 50 }); expect(yearIn(u, 2024)).toBeNull() })
test('January looks back', () => { expect(yearOf(new Date(2027, 0, 9))).toBe(2026); expect(yearOf(new Date(2026, 11, 26))).toBe(2026) })
test('badges are won at the goal, never past it', () => { const b = badges(u), get = (id: string) => b.find(x => x.id === id)!; expect(won(get('first'))).toBe(true); expect(won(get('week'))).toBe(true); expect(won(get('month'))).toBe(false); expect(get('million')).toMatchObject({ have: 1e6, need: 1e6 }); expect(new Set(b.map(x => x.id)).size).toBe(b.length) })
