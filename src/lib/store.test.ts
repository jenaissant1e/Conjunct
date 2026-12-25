import { beforeEach, expect, mock, test } from 'bun:test'
import type { Message, Session, TurnEvent } from './types'
// Replies can be faster than the call that starts them; nothing may be lost.
let fire: (e: TurnEvent) => void = () => {}, start: () => Promise<unknown> = async () => ({}), saved: Session, gets = 0, created: string[] = []
type Turn = { sessionId: string; text: string; modelKey: string; effort?: string }
let hold: (id: string) => Promise<void> = async () => {}
let turns: Turn[] = [], startFor: ((a: Turn) => Promise<unknown>) | null = null, savedDuo: Session | null = null, madeAt = -1, stopped: string[] = []
const msg = (id: string, role: 'user' | 'assistant', text = '') => ({ id, role, parts: text ? [{ type: 'text', text }] : [], createdAt: 1, status: 'streaming' }) as unknown as Message
const session = (messages: Message[] = []) => ({ id: 's', space: 'chat', title: 't', updatedAt: 1, messages }) as unknown as Session
const none = async () => () => {}
mock.module('./api', () => ({
  events: { turn: async (f: typeof fire) => { fire = f; return () => {} }, providers: none, models: none },
  api: { settingsGet: async () => ({ favorites: [] }), sessionsList: async () => [session()], projectsList: async () => [], providersStatus: async () => [], modelsList: async () => [], sessionGet: async (id: string) => { gets++; await hold(id); return structuredClone(id === 'd' && savedDuo ? savedDuo : saved) }, turnStart: (a: Turn) => { turns.push(a); return startFor ? startFor(a) : start() },
    sessionPartner: async () => { madeAt = turns.length; return structuredClone(savedDuo) }, sessionPart: async () => { const { messages: _m, partnerOf: _p, ...meta } = savedDuo!; return meta }, turnCancel: async (id: string) => { stopped.push(id) }, sessionUpdate: async (id: string, p: object) => { const { messages: _m, ...meta } = session(); return { ...meta, id, ...p } }, sessionTruncate: async (id: string, m: string) => { const s = structuredClone(id === 'd' ? useStore.getState().duo! : useStore.getState().session!); s.messages = s.messages.slice(0, s.messages.findIndex(x => x.id === m)); return s },
    sessionCreate: async (space: string) => { created.push(space); return side() }, sessionDelete: async () => {} },
}))
const { useStore } = await import('./store')
await useStore.getState().init()
const ev = (e: object) => fire({ sessionId: 's', messageId: 'a', ...e } as TurnEvent)
const text = () => useStore.getState().session!.messages.find(m => m.id === 'a')?.parts.map(p => (p.type === 'text' ? p.text : '')).join('')
const settle = () => new Promise(r => setTimeout(r, 20))
beforeEach(() => { turns = []; startFor = null; savedDuo = null; madeAt = -1; stopped = []; useStore.setState({ duo: null, duoModel: null, duoEffort: null }); gets = 0; saved = session(); useStore.setState({ session: session(), modelKey: 'm', busy: {}, permissions: [] }) })
test('words that arrive before the start call returns are kept, in order', async () => {
  start = async () => { ev({ type: 'text', delta: 'Hel' }); ev({ type: 'text', delta: 'lo' }); return { user: msg('u', 'user', 'hi'), assistant: msg('a', 'assistant') } }
  await useStore.getState().send('hi'); ev({ type: 'text', delta: '!' })
  expect(text()).toBe('Hello!'); expect(useStore.getState().busy.s).toBe(true)
})
test('a reply that ends before the start call returns is shown and not left busy', async () => {
  start = async () => { ev({ type: 'end', message: { ...msg('a', 'assistant', 'Done'), status: 'done' } }); return { user: msg('u', 'user', 'hi'), assistant: msg('a', 'assistant') } }
  await useStore.getState().send('hi')
  expect(text()).toBe('Done'); expect(useStore.getState().busy.s).toBe(false)
})
test('a failed start leaves the chat usable', async () => {
  start = async () => { throw new Error('no') }
  await useStore.getState().send('hi'); expect(useStore.getState().busy.s).toBe(false)
  start = async () => ({ user: msg('u', 'user', 'hi'), assistant: msg('a', 'assistant') })
  await useStore.getState().send('hi'); ev({ type: 'text', delta: 'ok' }); expect(text()).toBe('ok')
})
test('a reply started elsewhere, such as by an automation, appears in the open chat', async () => {
  saved = session([msg('u', 'user', 'hi'), msg('a', 'assistant', 'Wor')])
  ev({ type: 'text', delta: 'r' }); ev({ type: 'text', delta: 'king' }); await settle()
  expect(gets).toBe(1); expect(useStore.getState().busy.s).toBe(true); expect(useStore.getState().session!.messages).toHaveLength(2)
  ev({ type: 'end', message: { ...msg('a', 'assistant', 'Working'), status: 'done' } })
  expect(text()).toBe('Working'); expect(useStore.getState().busy.s).toBe(false)
})

// The side chat is a second live conversation next to the open one.
const side = (messages: Message[] = []) => ({ ...session(messages), id: 'x', title: '' }) as Session
const sideText = () => useStore.getState().side?.messages.filter(m => m.role === 'assistant').map(m => m.parts.map(p => (p.type === 'text' ? p.text : '')).join('')).join('|')
const at = (sessionId: string, messageId: string, e: object) => fire({ sessionId, messageId, ...e } as TurnEvent)
test('main and side replies stream at the same time without mixing', async () => {
  useStore.setState({ side: side() })
  start = async () => ({ user: msg('u', 'user', 'hi'), assistant: msg('a', 'assistant') }); await useStore.getState().send('hi')
  start = async () => ({ user: msg('xu', 'user', 'aside'), assistant: msg('xa', 'assistant') }); expect(await useStore.getState().sendSide('aside')).toBe(true)
  at('s', 'a', { type: 'text', delta: 'Main' }); at('x', 'xa', { type: 'text', delta: 'Side' }); at('s', 'a', { type: 'text', delta: '!' }); at('x', 'xa', { type: 'text', delta: '?' })
  expect(text()).toBe('Main!'); expect(sideText()).toBe('Side?'); expect(useStore.getState().session!.messages).toHaveLength(2)
  at('x', 'xa', { type: 'end', message: { ...msg('xa', 'assistant', 'Side?'), status: 'done' } })
  expect(useStore.getState().busy).toEqual({ s: true, x: false })
})
test('the first side message starts a chat without files, and early words are kept', async () => {
  useStore.setState({ side: null }); created = []
  start = async () => { at('x', 'xa', { type: 'text', delta: 'Early' }); return { user: msg('xu', 'user', 'q'), assistant: msg('xa', 'assistant') } }
  await useStore.getState().sendSide('q')
  expect(created).toEqual(['chat']); expect(sideText()).toBe('Early'); expect(useStore.getState().session!.id).toBe('s'); expect(useStore.getState().session!.messages).toHaveLength(0)
})
test('a failed side message says so and leaves both chats usable', async () => {
  useStore.setState({ side: side() }); start = async () => { throw new Error('no') }
  expect(await useStore.getState().sendSide('q')).toBe(false); expect(useStore.getState().busy.x).toBe(false)
})
test('opening the side chat as a full chat moves it, words and all', async () => {
  useStore.setState({ side: side([msg('xu', 'user', 'q'), msg('xa', 'assistant', 'Half a rep')]), busy: { x: true } }); saved = side([msg('xu', 'user', 'q')])
  await useStore.getState().openSession('x'); expect(useStore.getState().side).toBeNull(); expect(useStore.getState().session!.id).toBe('x')
  at('x', 'xa', { type: 'text', delta: 'ly' }); expect(text2()).toBe('Half a reply')
})
test('deleting the side chat clears it', async () => {
  useStore.setState({ side: side() }); await useStore.getState().deleteSession('x'); expect(useStore.getState().side).toBeNull(); expect(useStore.getState().session!.id).toBe('s')
})
const text2 = () => useStore.getState().session!.messages.find(m => m.id === 'xa')?.parts.map(p => (p.type === 'text' ? p.text : '')).join('')

// Two AIs in one chat.
const duoOf = (messages: Message[] = []) => ({ ...session(messages), id: 'd', partnerOf: 's', modelKey: 'm2' }) as Session
const words = (s: Session | null) => s?.messages.map(m => m.parts.map(p => (p.type === 'text' ? p.text : '')).join('')).join('|')
let n = 0
const both = async (a: Turn) => { n++; return { user: msg(`${a.sessionId}u${n}`, 'user', a.text), assistant: msg(a.sessionId === 'd' ? `da${n}` : `sa${n}`, 'assistant') } }
const ids = () => [useStore.getState().session!.messages.at(-1)!.id, useStore.getState().duo!.messages.at(-1)!.id]
const finish = (sid: string, mid: string, t: string) => at(sid, mid, { type: 'end', message: { ...msg(mid, 'assistant', t), status: 'done', modelName: sid === 'd' ? 'Two' : 'One' } })
test('one message goes to two AIs, each with its own model, and both stream without mixing', async () => {
  savedDuo = duoOf(); startFor = both; await useStore.getState().setDuo('m2', 'high'); await useStore.getState().send('hi')
  expect(madeAt).toBe(0); expect(turns.map(t => [t.sessionId, t.modelKey, t.text, t.effort])).toEqual([['s', 'm', 'hi', undefined], ['d', 'm2', 'hi', 'high']])
  const [a, b] = ids(); at('s', a, { type: 'text', delta: 'One' }); at('d', b, { type: 'text', delta: 'Two' }); at('s', a, { type: 'text', delta: '!' })
  expect(words(useStore.getState().session)).toBe('hi|One!'); expect(words(useStore.getState().duo)).toBe('hi|Two'); expect(useStore.getState().busy).toMatchObject({ s: true, d: true })
  finish('d', b, 'Two'); expect(useStore.getState().busy).toMatchObject({ s: true, d: false }); await useStore.getState().stop(); expect(stopped).toEqual(['s'])
})
test('when one AI fails to start, the other still answers', async () => {
  savedDuo = duoOf(); startFor = async a => { if (a.sessionId === 'd') throw new Error('no'); return both(a) }
  await useStore.getState().setDuo('m2'); await useStore.getState().send('hi'); expect(useStore.getState().busy).toMatchObject({ s: true, d: false }); expect(words(useStore.getState().session)).toBe('hi|')
})
test('editing a message changes it for both; trying again only asks the first AI', async () => {
  savedDuo = duoOf(); startFor = both; await useStore.getState().setDuo('m2'); await useStore.getState().send('hi'); let [a, b] = ids(); finish('s', a, 'A'); finish('d', b, 'B')
  await useStore.getState().editAndResend(useStore.getState().session!.messages[0].id, 'hey'); expect(words(useStore.getState().session)).toBe('hey|'); expect(words(useStore.getState().duo)).toBe('hey|')
  ;[a, b] = ids(); finish('s', a, 'A'); finish('d', b, 'B'); turns = []; await useStore.getState().retry(a); expect(turns.map(t => t.sessionId)).toEqual(['s'])
  finish('s', ids()[0], 'A2'); turns = []; await useStore.getState().retryDuo(); expect(turns.map(t => [t.sessionId, t.text])).toEqual([['d', 'hey']])
})
test('each AI gets the answer of the other to respond to', async () => {
  savedDuo = duoOf(); startFor = both; await useStore.getState().setDuo('m2'); await useStore.getState().send('hi'); const [a, b] = ids(); finish('s', a, 'Yes'); await useStore.getState().discuss(); expect(turns).toHaveLength(2)
  finish('d', b, 'No'); turns = []; await useStore.getState().discuss(); expect(turns.map(t => t.sessionId)).toEqual(['s', 'd']); expect(turns[0].text).toContain('Two answered'); expect(turns[0].text).toContain('> No'); expect(turns[1].text).toContain('> Yes')
})
test('the pair comes back when the chat is opened again, from either side, and can be ended', async () => {
  saved = { ...session([msg('u', 'user', 'hi')]), partner: 'd' } as Session; savedDuo = duoOf([msg('du', 'user', 'hi')])
  await useStore.getState().openSession('d'); expect(useStore.getState().session!.id).toBe('s'); expect(useStore.getState().duo!.id).toBe('d'); expect(useStore.getState().duoModel).toBe('m2')
  await useStore.getState().setDuo(null); expect(useStore.getState().duo).toBeNull(); expect(useStore.getState().session!.partner).toBeUndefined(); expect(useStore.getState().sessions.some(x => x.id === 'd')).toBe(true)
  useStore.getState().newSession(); expect(useStore.getState().duoModel).toBeNull()
})

// An AI that reached its limit.
const ais = [{ key: 'claude:a', provider: 'claude', name: 'A', brand: 'claude', efforts: [] }, { key: 'opencode:b', provider: 'opencode', name: 'B', brand: 'zai', efforts: [] }], ready = ['claude', 'opencode'].map(id => ({ id, state: 'connected', enabled: true }))
const hit = (mid: string, modelKey: string, t = '') => at('s', mid, { type: 'end', message: { ...msg(mid, 'assistant', t), status: 'error', error: 'Usage limit reached', modelKey } })
test('with automatic switching the next AI gets the question, once per AI', async () => {
  useStore.setState({ models: ais as never, providers: ready as never, modelKey: 'claude:a', settings: { limitSwitch: 'auto', favorites: [] } as never }); startFor = both
  await useStore.getState().send('hi'); hit(useStore.getState().session!.messages.at(-1)!.id, 'claude:a'); await settle()
  expect(turns.map(t => [t.modelKey, t.text])).toEqual([['claude:a', 'hi'], ['opencode:b', 'hi']]); expect(useStore.getState().session!.messages).toHaveLength(2)
  hit(useStore.getState().session!.messages.at(-1)!.id, 'opencode:b'); await settle(); expect(turns).toHaveLength(2)
})
test('half-done work is kept and picked up by the next AI', async () => {
  useStore.setState({ models: ais as never, providers: ready as never, modelKey: 'claude:a', settings: { limitSwitch: 'auto', favorites: [] } as never }); startFor = both
  await useStore.getState().send('hi'); hit(useStore.getState().session!.messages.at(-1)!.id, 'claude:a', 'Half'); await settle()
  expect(turns[1].modelKey).toBe('opencode:b'); expect(turns[1].text).toContain('Go on from where it stopped'); expect(words(useStore.getState().session)).toContain('hi|Half|')
})
test('without automatic switching nothing is sent by itself', async () => {
  useStore.setState({ models: ais as never, providers: ready as never, modelKey: 'claude:a', settings: { limitSwitch: 'ask', favorites: [] } as never }); startFor = both
  await useStore.getState().send('hi'); hit(useStore.getState().session!.messages.at(-1)!.id, 'claude:a'); await settle(); expect(turns).toHaveLength(1)
})

test('the conversation chosen last wins, however slowly the others load, and is selected at once', async () => {
  const wait: Record<string, () => void> = {}; hold = id => new Promise(r => { wait[id] = r }); const st = useStore.getState
  const one = st().openSession('p'); saved = { ...session(), id: 'p' }; expect(st().opening).toBe('p')
  const two = st().openSession('q'); expect(st().opening).toBe('q')
  saved = { ...session(), id: 'q' }; wait.q(); await two; expect(st().session!.id).toBe('q'); expect(st().opening).toBeNull()
  saved = { ...session(), id: 'p' }; wait.p(); await one; expect(st().session!.id).toBe('q')
  hold = async () => {}
})
test('going somewhere else while a conversation loads is not undone when it arrives', async () => {
  let go = () => {}; hold = () => new Promise(r => { go = r }); saved = { ...session(), id: 'p' }
  const p = useStore.getState().openSession('p'); useStore.getState().newSession('chat'); go(); await p
  expect(useStore.getState().session).toBeNull(); expect(useStore.getState().view).toBe('home'); hold = async () => {}
})
