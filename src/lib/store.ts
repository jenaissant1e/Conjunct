// SHARED CONTRACT. Global UI state. Feature-local state stays inside the feature folder.
import { fixFor } from '../chat/logic/errors'
import { nextAi } from '../chat/logic/limits'
import { create } from 'zustand'
import { api, events } from './api'
import type * as T from './types'
import { addTab, dropTab, inChat } from '../code/tabs'
export type View = 'home' | 'session' | 'vault' | 'connections' | 'compare' | 'usage' | 'transfer' | 'artifacts' | 'browser' | 'extensions' | 'automations' | 'agents' | 'presets' | 'rankings' | 'board'
export type CodePanel = 'files' | 'search' | 'changes' | 'tasks' | null
interface S {
  ready: boolean; space: T.Space; view: View
  settings: T.Settings | null; providers: T.ProviderStatus[]; models: T.Model[]
  sessions: T.SessionMeta[]; session: T.Session | null          // the open one
  opening: string | null                                         // chosen, and still being read
  side: T.Session | null; sideModel: string | null                // the side chat, live next to it
  /** A second AI in the open chat: it gets every message too. `duoModel` alone: chosen, but nothing was sent yet. */
  duo: T.Session | null; duoModel: string | null; duoEffort: string | null; duoPersona: string | null
  busy: Record<string, boolean>                                   // sessionId -> streaming
  permissions: T.PermissionRequest[]
  projects: T.Project[]; project: T.Project | null                // active project (Code space + vault)
  modelKey: string | null; effort: string | null                  // composer selection
  openFiles: string[]; activeFile: string | null; revealLine: number | null   // tabs of the panel in Code
  chatTabs: string[]; chatTab: string | null                      // tabs of the panel in Chat
  panelOpen: Record<T.Space, boolean>
  /** What the panel shows, for screens that only know these. Setting one opens or closes its tab (src/panel/state.ts). */
  codePanel: CodePanel; terminalOpen: boolean; sidebarOpen: boolean; paletteOpen: boolean; modelPickerOpen: boolean
  composerDraft: { text: string; nonce: number } | null           // push text into the composer
  useWorktree: boolean                                            // next new Code session gets its own worktree
  activeArtifact: string | null                                   // likewise in the session view; the Artifacts screen's own choice
  browserUrl: string | null                                       // set + setView('browser') to open a page
  toasts: { id: number; kind: 'info' | 'ok' | 'error'; text: string }[]
}
interface A {
  init(): Promise<void>
  toast(text: string, kind?: 'info' | 'ok' | 'error'): void; dismissToast(id: number): void
  /** Runs fn, shows a toast on failure, returns undefined then. */
  guard<R>(fn: () => Promise<R>): Promise<R | undefined>
  setSpace(s: T.Space): void; setView(v: View): void
  patchSettings(p: Partial<T.Settings>): Promise<void>
  openSession(id: string): Promise<void>; newSession(space?: T.Space): void
  patchSession(id: string, p: Parameters<typeof api.sessionUpdate>[1]): Promise<void>; deleteSession(id: string): Promise<void>
  /** `solo` keeps it from the second AI. */
  send(text: string, attachments?: T.Attachment[], modelKey?: string, solo?: boolean): Promise<void>
  setDuo(modelKey: string | null, effort?: string | null): Promise<void>
  retryDuo(): Promise<void>
  /** Sends into any chat, on screen or not, with that chat's own AI, thinking level and second AI. Throws when it could not start. */
  sendTo(sid: string, text: string, attachments: T.Attachment[]): Promise<{ user: T.Message; assistant: T.Message }>
  /** Goes on with another AI after one could not finish. */
  goOnWith(messageId: string, modelKey: string): Promise<void>
  /** Gives each AI the other's last answer to respond to. */
  discuss(): Promise<void>
  retry(messageId: string, modelKey?: string): Promise<void>
  editAndResend(messageId: string, text: string): Promise<void>
  /** Sends in the side chat, starting it when needed. False when nothing was sent. */
  sendSide(text: string, attachments?: T.Attachment[]): Promise<boolean>
  openSide(id: string): Promise<boolean>; newSide(): void
  stop(): Promise<void>; replyPermission(r: T.PermissionRequest, optionId: string): Promise<void>
  selectModel(key: string, effort?: string | null): void
  openProject(path: string): Promise<void>
  /** A file, or a tab id from code/tabs.ts. Opens the panel. */
  openFile(path: string, line?: number): void; closeFile(path: string): void
  draft(text: string): void
}
export type Store = S & A
/** What the message queue (lib/queue.ts) wants to know about replies. */
export const turnHooks: { shown?: (sid: string, m: T.Message) => void; ended?: (sid: string, m: T.Message) => void; dropped?: (sid: string, userId: string) => void; deleted?: (sid: string) => void } = {}
/** The replies being written, by chat. `busy` says the same for the screens that only need yes or no. */
const running = new Map<string, Set<string>>()
export const inFlight = (sid: string) => running.get(sid)?.size ?? 0
const now = () => Date.now()
let tid = 0
const upsertMeta = (l: T.SessionMeta[], m: T.SessionMeta) => [m, ...l.filter(x => x.id !== m.id)].sort((a, b) => b.updatedAt - a.updatedAt)
const metaOf = ({ messages: _m, reverted: _r, ...m }: T.Session): T.SessionMeta => m

const noDuo = { duo: null, duoModel: null, duoEffort: null, duoPersona: null }
const words = (m: T.Message) => m.parts.map(p => (p.type === 'text' ? p.text : '')).join('')
const lastAnswer = (s: T.Session) => { const m = s.messages[s.messages.length - 1]; return m?.role === 'assistant' && m.status === 'done' && words(m).trim() ? m : null }
const otherSaid = (m: T.Message) => `${m.modelName ?? 'Another AI'} answered the same message like this:\n\n${words(m).trim().replace(/^/gm, '> ')}\n\nWhere do you agree, where do you disagree, and would you change your answer?`
/** The same message in the second AI's chat: same words, counted from the end, as either chat may hold a retry. */
export const twinOf = (main: T.Session, duo: T.Session, m: T.Message): T.Message | null => {
  const same = (s: T.Session) => s.messages.filter(x => x.role === 'user' && words(x) === words(m)), a = same(main), b = same(duo), back = a.length - a.findIndex(x => x.id === m.id)
  return b[b.length - back] ?? null
}

export const useStore = create<Store>((set, get) => {
  let listing = false
  /** The two conversations on screen: the open session and the side chat. */
  const live = (sid: string) => { const { session, side, duo } = get(); return session?.id === sid ? session : side?.id === sid ? side : duo?.id === sid ? duo : null }
  const put = (sid: string, fn: (s: T.Session) => T.Session) => {
    if (live(sid)) set(x => ({ session: x.session?.id === sid ? fn(x.session) : x.session, side: x.side?.id === sid ? fn(x.side) : x.side, duo: x.duo?.id === sid ? fn(x.duo) : x.duo }))
  }
  /** Applies fn to one message of a session on screen. */
  const mutate = (sid: string, mid: string, fn: (m: T.Message) => T.Message) => put(sid, s => ({ ...s, messages: s.messages.map(m => (m.id === mid ? fn(m) : m)) }))
  const appendText = (m: T.Message, type: 'text' | 'thinking', delta: string): T.Message => {
    const last = m.parts[m.parts.length - 1]
    if (last && last.type === type) return { ...m, parts: [...m.parts.slice(0, -1), { type, text: last.text + delta }] }
    return { ...m, parts: [...m.parts, { type, text: delta }] }
  }
  const begins = (sid: string, mid: string) => { const l = running.get(sid); if (l) l.add(mid); else running.set(sid, new Set([mid])) }
  /** Events for a session whose messages are still on their way here; replayed once they arrive. */
  const waiting = new Map<string, T.TurnEvent[]>()
  const release = (sid: string) => { const l = waiting.get(sid); waiting.delete(sid); l?.forEach(onTurn) }
  /** A turn this window did not start (an automation, for one) writes into a session on screen: load its messages. */
  const adopt = async (sid: string) => {
    waiting.set(sid, [])
    const s = await api.sessionGet(sid).catch(() => null)
    if (s) put(sid, () => s)
    // The loaded copy already holds the text so far, and 'end' brings the whole message.
    waiting.set(sid, (waiting.get(sid) ?? []).filter(e => e.type !== 'text' && e.type !== 'thinking')); release(sid)
  }
  const onTurn = (e: T.TurnEvent) => {
    const { sessionId: sid, messageId: mid } = e
    const held = waiting.get(sid); if (held) return void held.push(e)
    if (e.type === 'text' || e.type === 'thinking' || e.type === 'tool' || e.type === 'permission') {
      if (!get().busy[sid]) running.delete(sid)
      begins(sid, mid); if (!get().busy[sid]) set(s => ({ busy: { ...s.busy, [sid]: true } }))
      // A second AI's chat is never listed by itself.
      if (get().duo?.id !== sid && !get().sessions.some(x => x.id === sid || x.partner === sid) && !listing) { listing = true; void api.sessionsList().then(sessions => set({ sessions }), () => {}).finally(() => { listing = false }) }
      const open = live(sid)
      if (open && !open.messages.some(m => m.id === mid)) { void adopt(sid); if (e.type === 'permission') onTurn(e); return }
    }
    switch (e.type) {
      case 'text': case 'thinking': return mutate(sid, mid, m => appendText(m, e.type, e.delta))
      case 'tool': return mutate(sid, mid, m => {
        const i = m.parts.findIndex(p => p.type === 'tool' && p.tool.id === e.tool.id)
        const part: T.Part = { type: 'tool', tool: e.tool }
        return { ...m, parts: i < 0 ? [...m.parts, part] : m.parts.map((p, j) => (j === i ? part : p)) }
      })
      case 'memory': return mutate(sid, mid, m => ({ ...m, parts: [...m.parts, { type: 'memory', title: e.title, path: e.path }] }))
      case 'usage': return mutate(sid, mid, m => ({ ...m, usage: { used: e.used, size: e.size } }))
      case 'permission': return set(s => ({ permissions: [...s.permissions.filter(p => p.requestId !== e.request.requestId), e.request] }))
      case 'permissionClosed': return set(s => ({ permissions: s.permissions.filter(p => p.requestId !== e.requestId) }))
      case 'title': put(sid, s => ({ ...s, title: e.title })); return set(s => ({ sessions: s.sessions.map(x => (x.id === sid ? { ...x, title: e.title } : x)) }))
      case 'end': {
        mutate(sid, mid, () => e.message)
        const l = running.get(sid); l?.delete(mid); if (!l?.size) running.delete(sid)
        if (e.message.error && get().session?.id === sid && get().settings?.limitSwitch === 'auto' && fixFor(e.message.error) === 'usage') setTimeout(() => autoSwitch(sid, e.message), 0)
        set(s => ({ busy: { ...s.busy, [sid]: !!l?.size }, permissions: s.permissions.filter(p => p.sessionId !== sid || p.messageId !== mid), sessions: s.sessions.map(x => (x.id === sid ? { ...x, updatedAt: now() } : x)) }))
        turnHooks.shown?.(sid, e.message)
        turnHooks.ended?.(sid, e.message)
      }
    }
  }
  /** AIs that already reached their limit since the user's last message, so that switching can't go round in circles. */
  let spent: string[] = []
  const autoSwitch = (sid: string, m: T.Message) => {
    const st = get(), s = st.session; if (s?.id !== sid || s.messages[s.messages.length - 1]?.id !== m.id || !m.modelKey) return
    spent.push(m.modelKey)
    const asked = [...s.messages].reverse().find(x => x.role === 'user'), next = nextAi(st.models, st.providers, m.modelKey, { tried: spent, favorites: st.settings?.favorites, vision: !!asked?.attachments?.some(a => a.kind === 'image'), paid: false })
    if (!next) return
    st.toast(`${m.modelName ?? 'This AI'} reached its limit. Going on with ${next.name}.`); void st.goOnWith(m.id, next.key)
  }
  /** Starts a reply. Throws when it can't. */
  const start = async (sid: string, text: string, attachments: T.Attachment[], modelKey: string, effort?: string) => {
    if (!get().busy[sid]) running.delete(sid)
    set(x => ({ busy: { ...x.busy, [sid]: true } })); if (!waiting.has(sid)) waiting.set(sid, [])
    let r: { user: T.Message; assistant: T.Message }
    try { r = await api.turnStart({ sessionId: sid, text, attachments, modelKey, effort }) }
    catch (e) { release(sid); set(x => ({ busy: { ...x.busy, [sid]: inFlight(sid) > 0 } })); throw e }
    begins(sid, r.assistant.id)
    put(sid, s => { const have = new Set(s.messages.map(m => m.id)); return { ...s, modelKey, messages: [...s.messages, ...[r.user, r.assistant].filter(m => !have.has(m.id))] } })
    const meta = get().sessions.find(m => m.id === sid), brand = get().models.find(m => m.key === modelKey)?.brand
    if (meta) set(x => ({ sessions: upsertMeta(x.sessions, { ...meta, title: meta.title || text.slice(0, 60), modelKey, brand, updatedAt: now(), preview: text.slice(0, 120) }) }))
    release(sid); return r
  }
  const turn = async (sid: string, text: string, attachments: T.Attachment[], modelKey: string, effort?: string): Promise<boolean> =>
    !get().busy[sid] && !!(await get().guard(() => start(sid, text, attachments, modelKey, effort)))
  /** The second AI's chat, ready for the next message. It is made before that message, so it starts with what was said until then. */
  const pair = async (id: string) => {
    const { duoModel: key, duoEffort, duoPersona } = get(); if (!key) return null
    let d = get().duo
    if (!d) {
      const made = await get().guard(() => api.sessionPartner(id, key)); if (!made) return null
      if (duoPersona) { const m = await get().guard(() => api.sessionUpdate(made.id, { persona: duoPersona })); if (m) made.persona = m.persona }
      d = made; if (get().session?.id === id) set(x => ({ duo: made, session: x.session && { ...x.session, partner: made.id } }))
      set(x => ({ sessions: x.sessions.map(l => (l.id === id ? { ...l, partner: made.id } : l)) }))
    }
    return { id: d.id, key, effort: duoEffort ?? undefined }
  }
  const pickModel = (space: T.Space, models = get().models) => {
    const st = get().settings, want = space === 'chat' ? st?.defaultModelChat : st?.defaultModelCode
    return (models.find(m => m.key === want) ?? models.find(m => st?.favorites.includes(m.key)) ?? models.find(m => m.provider === 'antigravity' && m.brand === 'gemini') ?? models[0])?.key ?? null
  }
  const setModels = (models: T.Model[]) => set(s => ({ models, modelKey: s.modelKey && models.some(m => m.key === s.modelKey) ? s.modelKey : pickModel(s.space, models) }))
  return {
    ready: false, space: 'chat', view: 'home', settings: null, providers: [], models: [], sessions: [], session: null, opening: null, side: null, sideModel: null, ...noDuo, busy: {}, permissions: [],
    projects: [], project: null, modelKey: null, effort: null, openFiles: [], activeFile: null, revealLine: null, chatTabs: [], chatTab: null, panelOpen: { chat: false, code: false },
    codePanel: null, terminalOpen: false, sidebarOpen: true, paletteOpen: false, modelPickerOpen: false, composerDraft: null, useWorktree: false, activeArtifact: null, browserUrl: null, toasts: [],
    async init() {
      if (get().ready) return
      await Promise.all([events.turn(onTurn), events.providers(providers => set({ providers })), events.models(setModels)])
      const [settings, sessions, projects] = await Promise.all([api.settingsGet(), api.sessionsList(), api.projectsList()])
      set({ settings, sessions, projects, project: projects[0] ?? null, ready: true })
      // Slow (they start the AI engines), so the window never waits for them.
      void get().guard(async () => { set({ providers: await api.providersStatus() }) })
      void get().guard(async () => setModels(await api.modelsList()))
    },
    toast(text, kind = 'info') { const id = ++tid; set(s => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] })); setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 3500) },
    dismissToast(id) { set(s => ({ toasts: s.toasts.filter(t => t.id !== id) })) },
    async guard(fn) { try { return await fn() } catch (e) { get().toast(e instanceof Error ? e.message : String(e), 'error'); return undefined } },
    setSpace(space) { if (space === get().space) return; set({ space, view: 'home', session: null, opening: null, ...noDuo, modelKey: pickModel(space), effort: null }) },
    setView(view) { set({ view, opening: null }) },
    async patchSettings(p) { const r = await get().guard(() => api.settingsSet(p)); if (r) set({ settings: r }) },
    async openSession(id) {
      set({ opening: id })
      const s = await get().guard(() => api.sessionGet(id))
      if (get().opening !== id) return                  // something else was chosen meanwhile
      if (!s) return set({ opening: null })
      if (s.partnerOf) return get().openSession(s.partnerOf)
      const duo = s.partner ? await api.sessionGet(s.partner).catch(() => null) : null
      if (get().opening !== id) return
      const model = s.modelKey && get().models.some(m => m.key === s.modelKey) ? s.modelKey : get().modelKey
      // The side chat opened as a full chat: its copy here already has every word of a reply still being written.
      set(x => ({ opening: null, session: x.side?.id === id ? { ...s, messages: x.side.messages } : s, side: x.side?.id === id ? null : x.side, space: s.space, view: 'session', modelKey: model, effort: s.effort ?? null, duo, duoModel: duo?.modelKey ?? null, duoEffort: duo?.effort ?? null, duoPersona: duo?.persona ?? null }))
      if (s.project && s.project !== get().project?.path) await get().openProject(s.project)
    },
    newSession(space = get().space) { set({ space, session: null, opening: null, ...noDuo, view: 'home', ...(space !== get().space ? { modelKey: pickModel(space), effort: null } : {}) }) },
    async patchSession(id, p) {
      const m = await get().guard(() => api.sessionUpdate(id, p)); if (!m) return
      put(id, s => ({ ...s, ...m })); set(s => ({ sessions: upsertMeta(s.sessions, m) }))
    },
    async deleteSession(id) {
      await get().guard(async () => { await api.sessionDelete(id); turnHooks.deleted?.(id); set(s => ({ sessions: s.sessions.filter(x => x.id !== id), side: s.side?.id === id ? null : s.side, ...(s.session?.id === id ? { session: null, ...noDuo, view: 'home' as View } : {}) })) })
    },
    async send(text, attachments = [], key, solo = false) {
      const modelKey = key ?? get().modelKey; if (!solo) spent = []
      if (!modelKey) return get().toast('No AI is connected yet. Open Connections to check.', 'error')
      if (get().space === 'code' && !get().project) return get().toast('Open a project folder first.', 'error')
      let s = get().session
      if (!s) {
        const c = await get().guard(() => api.sessionCreate(get().space, get().space === 'code' ? get().project!.path : undefined, get().space === 'code' && get().useWorktree)); if (!c) return
        s = c; set(x => ({ session: c, view: 'session', sessions: upsertMeta(x.sessions, metaOf(c)) }))
      }
      const id = s.id, second = solo ? null : await pair(id)
      await Promise.all([turn(id, text, attachments, modelKey, get().effort ?? undefined), second && turn(second.id, text, attachments, second.key, second.effort)])
    },
    async sendTo(sid, text, attachments) {
      const { session, modelKey, effort, sessions } = get(), open = session?.id === sid, meta = open ? session : sessions.find(m => m.id === sid)
      const key = open ? modelKey : meta?.modelKey ?? modelKey; if (!key) throw new Error('No AI is connected yet. Open Connections to check.')
      let second = open ? await pair(sid) : null
      if (!open && meta?.partner) { const p = await api.sessionGet(meta.partner); if (p.modelKey) second = { id: p.id, key: p.modelKey, effort: p.effort } }
      // The second AI answers next to it; its problems are its own.
      const [r] = await Promise.all([start(sid, text, attachments, key, (open ? effort : meta?.effort) ?? undefined), second && turn(second.id, text, attachments, second.key, second.effort)])
      return r
    },
    async setDuo(key, effort) {
      const { session, duo, models } = get()
      if (key) {
        const level = effort ?? models.find(m => m.key === key)?.defaultEffort ?? null
        set({ duoModel: key, duoEffort: level })
        if (duo) await get().guard(() => api.sessionUpdate(duo.id, { modelKey: key, effort: level ?? undefined }))
        return
      }
      if (!session || !duo) return set(noDuo)
      if (get().busy[duo.id]) await get().guard(() => api.turnCancel(duo.id))
      const m = await get().guard(() => api.sessionPart(session.id)); if (!m) return
      set(x => ({ ...(x.session?.id === session.id ? { ...noDuo, session: { ...x.session, partner: undefined } } : {}), sessions: upsertMeta(x.sessions.map(l => (l.id === session.id ? { ...l, partner: undefined } : l)), m) }))
    },
    async retryDuo() {
      const { duo, duoModel, duoEffort } = get(); if (!duo || !duoModel || get().busy[duo.id]) return
      const u = [...duo.messages].reverse().find(m => m.role === 'user'); if (!u) return
      const t = await get().guard(() => api.sessionTruncate(duo.id, u.id)); if (!t) return
      put(duo.id, () => t); await turn(duo.id, words(u), u.attachments ?? [], duoModel, duoEffort ?? undefined)
    },
    async goOnWith(messageId, key) {
      const s = get().session, m = s?.messages.find(x => x.id === messageId); if (!s || !m || get().busy[s.id]) return
      // With part of the work done, the next AI picks it up there; it is told everything said so far. Otherwise it simply gets the question.
      if (m.parts.every(p => p.type === 'thinking')) return get().retry(messageId, key)
      get().selectModel(key); await get().send('The previous AI had to stop before it was done. Go on from where it stopped, and check what it already changed first.', [], key, true)
    },
    async discuss() {
      const { session, duo, modelKey, duoModel, effort, duoEffort, busy } = get(); if (!session || !duo || !modelKey || !duoModel || busy[session.id] || busy[duo.id]) return
      const a = lastAnswer(session), b = lastAnswer(duo); if (!a || !b) return
      await Promise.all([turn(session.id, otherSaid(b), [], modelKey, effort ?? undefined), turn(duo.id, otherSaid(a), [], duoModel, duoEffort ?? undefined)])
    },
    async sendSide(text, attachments = []) {
      const { sideModel, modelKey, models } = get(), key = sideModel && models.some(m => m.key === sideModel) ? sideModel : modelKey
      if (!key) { get().toast('No AI is connected yet. Open Connections to check.', 'error'); return false }
      let s = get().side
      if (!s) {
        const c = await get().guard(() => api.sessionCreate('chat')); if (!c) return false
        s = c; set(x => ({ side: c, sessions: upsertMeta(x.sessions, metaOf(c)) }))
      }
      return turn(s.id, text, attachments, key, models.find(m => m.key === key)?.defaultEffort)
    },
    async openSide(id) { const s = await api.sessionGet(id).catch(() => null); if (!s || get().session?.id === id) return false; set({ side: s, sideModel: s.modelKey ?? null }); return true },
    newSide() { set({ side: null }) },
    async retry(messageId, key) {
      const s = get().session; if (!s || get().busy[s.id]) return
      const i = s.messages.findIndex(m => m.id === messageId), u = s.messages.slice(0, i).reverse().find(m => m.role === 'user'); if (!u) return
      const t = await get().guard(() => api.sessionTruncate(s.id, u.id)); if (!t) return
      turnHooks.dropped?.(s.id, u.id)
      set({ session: t }); if (key) get().selectModel(key)
      await get().send(words(u), u.attachments ?? [], key, true)
    },
    async editAndResend(messageId, text) {
      const s = get().session; if (!s || get().busy[s.id]) return
      const old = s.messages.find(m => m.id === messageId)
      const t = await get().guard(() => api.sessionTruncate(s.id, messageId)); if (!t) return
      turnHooks.dropped?.(s.id, messageId)
      set({ session: t })
      const { duo } = get(), twin = duo && old ? twinOf(s, duo, old) : null
      if (duo && twin) {
        if (get().busy[duo.id]) await get().guard(() => api.turnCancel(duo.id))
        const d = await get().guard(() => api.sessionTruncate(duo.id, twin.id)); if (d) { put(duo.id, () => d); set(x => ({ busy: { ...x.busy, [duo.id]: false } })) }
      }
      await get().send(text, old?.attachments ?? [])
    },
    async stop() { const { session, duo, busy } = get(); await Promise.all([session, duo].map(s => s && (s === session || busy[s.id]) && get().guard(() => api.turnCancel(s.id)))) },
    async replyPermission(r, optionId) { set(s => ({ permissions: s.permissions.filter(p => p.requestId !== r.requestId) })); await get().guard(() => api.permissionReply(r.requestId, optionId)) },
    selectModel(key, effort) { const m = get().models.find(x => x.key === key); set({ modelKey: key, effort: effort ?? m?.defaultEffort ?? null }); const s = get().session; if (s) void get().patchSession(s.id, { modelKey: key, effort: effort ?? m?.defaultEffort }) },
    async openProject(path) {
      const p = await get().guard(() => api.projectOpen(path)); if (!p) return
      const same = get().project?.path === p.path
      set(s => ({ project: p, projects: [p, ...s.projects.filter(x => x.path !== p.path)], ...(same ? {} : { openFiles: [], activeFile: null }) }))
    },
    openFile(path, line) {
      set(s => (s.space === 'chat' && inChat(path) ? { chatTabs: addTab(s.chatTabs, path), chatTab: path, panelOpen: { ...s.panelOpen, chat: true } }
        : { openFiles: addTab(s.openFiles, path), activeFile: path, revealLine: line ?? null, panelOpen: { ...s.panelOpen, code: true } }))
    },
    closeFile(path) {
      set(s => {
        if (s.space === 'chat' && inChat(path)) { const n = dropTab(s.chatTabs, s.chatTab, path); return { chatTabs: n.tabs, chatTab: n.active } }
        const n = dropTab(s.openFiles, s.activeFile, path); return { openFiles: n.tabs, activeFile: n.active }
      })
    },
    draft(text) { set({ composerDraft: { text, nonce: now() } }) },
  }
})
