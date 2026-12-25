import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { localCore } from '../core/local'
import type { Message, Session, TurnEvent } from '../lib/types'
// The queue against the real store and the real queue rules; only the AI at the other end is played here.
let fire: (e: TurnEvent) => void = () => {}, n = 0, said: string[] = [], cancels: string[] = [], down = '', disk: string | null = null
const live = new Map<string, string>(), chats = new Map<string, Session>()
const files = { read: async () => disk, write: async (_: string, t: string) => { disk = t }, backup: async () => {}, readJson: async () => '', writeJson: async () => {} }
let core = localCore(files, () => {})
const msg = (id: string, role: 'user' | 'assistant', text = '', status: Message['status'] = 'done'): Message => ({ id, role, createdAt: ++n, parts: text ? [{ type: 'text', text }] : [], status })
const none = async () => () => {}
const need = (id: string) => { const s = chats.get(id); if (!s) throw new Error('gone'); return s }
const over = (sid: string, x: Partial<Message> = {}) => {
  const mid = [...live].find(([, s]) => s === sid)?.[0]; if (!mid) throw new Error(`nothing runs in ${sid}`)
  live.delete(mid); const m = { ...msg(mid, 'assistant', 'answer'), ...x }, s = need(sid); s.messages = s.messages.map(o => (o.id === mid ? m : o)); fire({ sessionId: sid, messageId: mid, type: 'end', message: m })
}
mock.module('../lib/api', () => ({
  events: { turn: async (f: typeof fire) => { fire = f; return () => {} }, providers: none, models: none, queue: none },
  api: {
    settingsGet: async () => ({ favorites: [], maxConcurrentRequests: 1 }), sessionsList: async () => [], projectsList: async () => [], providersStatus: async () => [], modelsList: async () => [],
    sessionGet: async (id: string) => structuredClone(need(id)), sessionTruncate: async (id: string, m: string) => { const s = need(id); s.messages = s.messages.slice(0, s.messages.findIndex(x => x.id === m)); return structuredClone(s) },
    turnStart: async (a: { sessionId: string; text: string }) => {
      if (down) throw new Error(down)
      said.push(`${a.sessionId}:${a.text}`); const u = msg(`u${++n}`, 'user', a.text), r = msg(`r${++n}`, 'assistant', '', 'streaming')
      live.set(r.id, a.sessionId); need(a.sessionId).messages.push(u, r); return structuredClone({ user: u, assistant: r })
    },
    turnCancel: async (id: string) => { cancels.push(id); setTimeout(() => { while ([...live.values()].includes(id)) over(id, { status: 'cancelled' }) }, 30) },
    queueList: (conversationId: string) => core.queue_list({ conversationId }), queuePush: (conversationId: string, text: string) => core.queue_push({ conversationId, text, attachments: [] }),
    queueEdit: (id: string, text: string) => core.queue_edit({ id, text }), queueRemove: (id: string) => core.queue_remove({ id }), queueReorder: (conversationId: string, ids: string[]) => core.queue_reorder({ conversationId, ids }),
    queuePromote: (id: string) => core.queue_promote({ id }), queueStatus: (id: string, status: 'queued', error?: string) => core.queue_status({ id, status, error }), queueFlush: (conversationId: string) => core.queue_flush({ conversationId }),
    queueSettle: (conversationId: string) => core.queue_settle({ conversationId }), queueClear: (conversationId: string) => core.queue_clear({ conversationId }),
  },
}))
const { turnHooks, useStore } = await import('../lib/store'), Q = await import('./queue')
// Other test files use the same store in the same run.
const fresh = useStore.getState(), hooks = { ...turnHooks }
afterAll(() => { useStore.setState(fresh, true); Object.assign(turnHooks, { ended: undefined, dropped: undefined, deleted: undefined }, hooks) })
await useStore.getState().init(); await Q.startQueue()
const tick = (ms = 15) => new Promise(r => setTimeout(r, ms))
const rows = (sid: string) => (Q.useQueue.getState().lists[sid] ?? []).map(m => `${m.text}:${m.status}`)
const id = (sid: string, text: string) => { const m = Q.useQueue.getState().lists[sid]?.find(x => x.text === text); if (!m) throw new Error(`no ${text}`); return m.id }
let k = 0, a = 'a', b = 'b'
const chat = (id: string): Session => ({ id, space: 'chat', title: id, createdAt: 1, updatedAt: 1, pinned: false, archived: false, access: 'ask', messageCount: 0, preview: '', modelKey: `model-${id}`, messages: [] })
beforeEach(async () => {
  k++; a = `a${k}`; b = `b${k}`; said = []; cancels = []; down = ''; live.clear()
  for (const x of [a, b]) chats.set(x, chat(x))
  useStore.setState(s => ({ session: chat(a), sessions: [chat(a), chat(b)], modelKey: 'm', busy: {}, settings: s.settings && { ...s.settings, maxConcurrentRequests: 1 } }))
  await useStore.getState().send('first')
})

test('waiting messages leave the reply alone and go out one by one when it is done', async () => {
  await Q.enqueue(a, 'x', []); await Q.enqueue(a, 'y', []); await tick()
  expect(said).toEqual([`${a}:first`]); expect(cancels).toEqual([]); expect(rows(a)).toEqual(['x:queued', 'y:queued'])
  over(a); await tick(); expect(said.slice(1)).toEqual([`${a}:x`]); expect(rows(a)).toEqual(['x:sent', 'y:queued'])
  over(a); await tick(); expect(rows(a)).toEqual(['y:sent']); over(a); await tick()
  expect(said).toEqual([`${a}:first`, `${a}:x`, `${a}:y`]); expect(rows(a)).toEqual([])
})
test('Send now stops the reply and sends that message next', async () => {
  for (const t of ['x', 'y', 'z']) await Q.enqueue(a, t, [])
  await Q.sendNow(a, id(a, 'z')); await tick()
  expect(cancels).toEqual([a]); expect(said.slice(1)).toEqual([`${a}:z`]); expect(rows(a)).toEqual(['z:sent', 'x:queued', 'y:queued'])
})
test('after Stop the rest waits, and Flush sends it in order', async () => {
  await Q.enqueue(a, 'x', []); await Q.enqueue(a, 'y', []); over(a, { status: 'cancelled' }); await tick()
  expect(said).toHaveLength(1); await Q.flushQueue(a); expect(said.slice(1)).toEqual([`${a}:x`]); over(a); await tick(); expect(said.slice(2)).toEqual([`${a}:y`])
})
test('a message that can not be sent shows why and is not tried again by itself', async () => {
  await Q.enqueue(a, 'x', []); await Q.enqueue(a, 'y', []); down = 'No connection.'; over(a); await tick()
  expect(rows(a)).toEqual(['x:failed', 'y:queued']); expect(Q.useQueue.getState().lists[a][0].error).toBe('No connection.')
  down = ''; await Q.sendNow(a, id(a, 'x')); expect(said.slice(1)).toEqual([`${a}:x`]); over(a); await tick(); expect(said.slice(2)).toEqual([`${a}:y`])
})
test('a reply that fails without a word can be sent again without saying it twice', async () => {
  await Q.enqueue(a, 'x', []); over(a); await tick(); over(a, { status: 'error', error: 'Offline.', parts: [] }); await tick()
  expect(rows(a)).toEqual(['x:failed']); await Q.retryQueued(a, id(a, 'x')); await tick()
  expect(useStore.getState().session?.messages.filter(m => m.role === 'user').map(m => m.parts[0])).toEqual([{ type: 'text', text: 'first' }, { type: 'text', text: 'x' }])
})
test('each chat has its own queue, also while another one is open', async () => {
  await Q.enqueue(a, 'for a', []); useStore.setState({ session: chat(b) }); await useStore.getState().send('hello b'); await Q.enqueue(b, 'for b', [])
  expect(rows(a)).toEqual(['for a:queued']); expect(rows(b)).toEqual(['for b:queued'])
  over(a); await tick(); expect(said.at(-1)).toBe(`${a}:for a`); expect(rows(b)).toEqual(['for b:queued']); expect(useStore.getState().session?.messages).toHaveLength(2)
})
test('two at a time only when the setting allows it', async () => {
  useStore.setState(s => ({ settings: s.settings && { ...s.settings, maxConcurrentRequests: 2 } }))
  await Q.enqueue(a, 'x', []); await Q.enqueue(a, 'y', []); await tick()
  expect(said).toEqual([`${a}:first`, `${a}:x`]); expect(rows(a)).toEqual(['x:sent', 'y:queued']); expect(useStore.getState().busy[a]).toBe(true)
  over(a); await tick(); expect(said.at(-1)).toBe(`${a}:y`); over(a); await tick(); expect(useStore.getState().busy[a]).toBe(true); over(a); await tick(); expect(useStore.getState().busy[a]).toBe(false); expect(rows(a)).toEqual([])
})
test('after a restart the queue is back in order and nothing is sent by itself', async () => {
  await Q.enqueue(a, 'x', []); await Q.enqueue(a, 'y', []); await Q.reorderQueue(a, [id(a, 'y'), id(a, 'x')])
  core = localCore(files, () => {}); expect((await core.queue_list({ conversationId: a })).map(m => [m.text, m.status])).toEqual([['y', 'queued'], ['x', 'queued']]); await tick(); expect(said).toHaveLength(1)
})
