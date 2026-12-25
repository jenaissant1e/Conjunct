import { describe, expect, test } from 'bun:test'
import type { Automation, AutomationRun, Message, PermissionRequest, SessionMeta } from '../lib/types'
import { quoteMain } from './quote'
import { finishedJobs, runningJobs, type Reply } from './jobs'

const m = (id: string, role: 'user' | 'assistant', text: string, more: object = {}) => ({ id, role, createdAt: 1, status: 'done', modelName: role === 'user' ? undefined : 'Claude', parts: text ? [{ type: 'text', text }] : [], ...more }) as unknown as Message
describe('quoting the main conversation', () => {
  const messages = [m('1', 'user', 'first'), m('2', 'assistant', 'second'), m('3', 'user', 'third')]
  test('names who said what, in order', () => {
    const q = quoteMain({ title: 'Garden', messages })!
    expect(q.text.indexOf('User:\nfirst')).toBeLessThan(q.text.indexOf('Claude:\nsecond')); expect(q.text).toContain('Garden'); expect(q.last).toBe('3')
  })
  test('sends only what is new', () => { const q = quoteMain({ title: '', messages }, '2')!; expect(q.text).toContain('third'); expect(q.text).not.toContain('second'); expect(quoteMain({ title: '', messages }, '3')).toBeNull() })
  test('a deleted marker starts over', () => expect(quoteMain({ title: '', messages }, 'gone')!.text).toContain('first'))
  test('keeps the newest when there is too much, and shortens long messages', () => {
    const q = quoteMain({ title: '', messages: [m('1', 'user', 'old '.repeat(1000)), m('2', 'assistant', 'x'.repeat(9000)), m('3', 'user', 'new')] }, null, 7000)!
    expect(q.text).toContain('new'); expect(q.text).toContain('characters left out'); expect(q.text).toContain('Earlier messages are left out'); expect(q.text).not.toContain('old old'); expect(q.text.length).toBeLessThan(7600)
  })
  test('a reply still being written is quoted again later', () => {
    const q = quoteMain({ title: '', messages: [...messages, m('4', 'assistant', 'half', { status: 'streaming' })] })!
    expect(q.text).toContain('still writing'); expect(q.last).toBe('3')
  })
  test('nothing to quote', () => expect(quoteMain({ title: 'x', messages: [m('1', 'assistant', '')] })).toBeNull())
})

const s = (id: string, more: object = {}) => ({ id, title: id.toUpperCase(), space: 'code', updatedAt: 1, project: 'E:\\work\\garden', brand: 'claude', ...more }) as unknown as SessionMeta
const run = (id: string, more: object = {}) => ({ id, automationId: 'auto', startedAt: 10, status: 'running', reason: 'Every morning', ...more }) as unknown as AutomationRun
const autos = [{ id: 'auto', name: 'Morning check', space: 'chat' }] as unknown as Automation[]
const reply = (sessionId: string, more: Partial<Reply> = {}): Reply => ({ key: sessionId + '-m', sessionId, title: 'Old', status: 'done', startedAt: 20, endedAt: 30, ...more })
describe('background tasks', () => {
  test('lists busy sessions with project and step, those that wait for the user first', () => {
    const l = runningJobs({ busy: { a: true, b: true, c: false }, sessions: [s('a'), s('b'), s('c')], permissions: [{ sessionId: 'a' }] as PermissionRequest[] }, { steps: { a: { at: 5, text: 'Edit x' }, b: { at: 9, text: 'Writing' } }, runs: [], autos })
    expect(l.map(j => [j.title, j.project, j.step, j.waiting])).toEqual([['A', 'garden', 'Edit x', true], ['B', 'garden', 'Writing', false]])
  })
  test('an automation and the reply it drives are one task', () => {
    const l = runningJobs({ busy: { a: true }, sessions: [s('a')], permissions: [] }, { steps: {}, runs: [run('r', { sessionId: 'a' }), run('done', { status: 'done', endedAt: 11 })], autos })
    expect(l).toHaveLength(1); expect(l[0]).toMatchObject({ title: 'Morning check', runId: 'r', sessionId: 'a' })
  })
  test('finished: newest first, only since the app started, each once', () => {
    const l = finishedJobs([s('a'), s('b')], { since: 15, autos, replies: [reply('a'), reply('b', { status: 'error', error: 'No network', endedAt: 40 })], runs: [run('r', { sessionId: 'a', status: 'done', endedAt: 31 }), run('old', { status: 'error', endedAt: 12 }), run('skip', { status: 'skipped', endedAt: 33 })] })
    expect(l.map(j => [j.key, j.status, j.step])).toEqual([['b-m', 'error', 'No network'], ['r', 'done', '']])
  })
})
