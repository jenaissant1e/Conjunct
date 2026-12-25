import { describe as suite, expect, test } from 'bun:test'
import type { Automation, AutomationRun } from '../lib/types'
import { blank, copyOf, describe, example, EXAMPLES, freshTrigger, fromField, problems, toField, took, when } from './logic'

const now = new Date(2026, 11, 22, 9, 0).getTime()
suite('automation words', () => {
  test('schedules read like sentences', () => {
    const w = (days: number[], time = '08:30') => describe({ type: 'weekly', days, time }, now)
    expect([w([1, 2, 3, 4, 5]), w([0, 6]), w([0, 1, 2, 3, 4, 5, 6]), w([5]), w([0, 3, 1])]).toEqual(['Weekdays at 08:30', 'Weekends at 08:30', 'Every day at 08:30', 'Every Friday at 08:30', 'Mon, Wed, Sun at 08:30'])
    const i = (everyMinutes: number) => describe({ type: 'interval', everyMinutes }, now)
    expect([i(5), i(60), i(90), i(120), i(1440), i(4320)]).toEqual(['Every 5 minutes', 'Every hour', 'Every 90 minutes', 'Every 2 hours', 'Every day', 'Every 3 days'])
    expect(describe({ type: 'once', at: now + 86_400_000 }, now)).toBe('Once: Tomorrow, 09:00')
  })
  test('times', () => {
    expect([when(now, now), when(now - 86_400_000, now), when(new Date(2027, 0, 4, 7, 5).getTime(), now)]).toEqual(['Today, 09:00', 'Yesterday, 09:00', 'Mon 4 Jan 2027, 07:05'])
    expect(fromField(toField(now))).toBe(now); expect(fromField('')).toBe(0)
    const r = (ms: number) => took({ startedAt: now, endedAt: now + ms } as AutomationRun)
    expect([r(4000), r(74_000), r(3_720_000)]).toEqual(['4 s', '1 min 14 s', '1 h 2 min'])
    expect((freshTrigger('once', now) as { at: number }).at).toBe(new Date(2026, 11, 22, 10, 0).getTime())
  })
})
suite('automation form', () => {
  const good: Automation = { ...blank({ project: 'C:\\x', modelKey: 'a:b' }), name: 'n', prompt: 'p' }
  test('starts safe', () => { expect(good.access).toBe('read'); expect(good.worktree).toBe(true); expect(problems(good, now)).toEqual({}) })
  test('says what is missing', () => {
    expect(Object.keys(problems({ ...blank({}), space: 'code' }, now))).toEqual(['name', 'prompt', 'project', 'model'])
    const t = (trigger: Automation['trigger'], p: Partial<Automation> = {}) => !!problems({ ...good, trigger, ...p }, now).trigger
    expect([t({ type: 'once', at: now }), t({ type: 'once', at: 0 }), t({ type: 'interval', everyMinutes: 4 }), t({ type: 'interval', everyMinutes: NaN }), t({ type: 'weekly', days: [], time: '08:00' }), t({ type: 'weekly', days: [1], time: '' }), t({ type: 'files', glob: ' ' }), t({ type: 'files', glob: '*' }, { space: 'chat' })]).toEqual(Array(8).fill(true))
    expect(t({ type: 'once', at: now }, { enabled: false })).toBe(false)
    expect(problems({ ...good, maxMinutes: 0 }, now).limit).toBeTruthy()
  })
  test('examples are complete and never risky', () => {
    for (const e of EXAMPLES) {
      const a = example(e, blank({ project: 'C:\\x', modelKey: 'a:b' }))
      expect(problems(a, now)).toEqual({})
      expect(a.space === 'chat' ? a.project === undefined : a.access === 'read' || (a.access === 'edits' && a.worktree)).toBe(true)
    }
  })
  test('a copy is a new automation', () => { const c = copyOf({ ...good, id: 'x', nextRunAt: 5, trigger: { type: 'once', at: 1 } }); expect([c.id, c.name, c.nextRunAt, c.enabled]).toEqual(['', 'n (copy)', undefined, false]) })
})
