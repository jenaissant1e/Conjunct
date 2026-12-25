// State that belongs to the chat feature only: drafts, messages on their way, side runs (compare, second opinion), artifacts.
import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { isTauri, convertFileSrc } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Access, Artifact, Attachment, Checkpoint, Message, Session, SessionMeta, TurnEvent } from '../lib/types'
import { ARTIFACTS, DRAFTS, FILE_LISTS, SECOND_OPINIONS, SIDE_RUNS, THUMBS, THUMB_BYTES } from '../lib/limits'
import { Lru } from '../lib/lru'
import { useCompacting } from './compacting'
import { applyTurn } from './logic/parts'
import { safeUrl } from './logic/markdown'
import { startMode } from './logic/access'

const read = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? '') as T } catch { return d } }
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage full: only convenience data is lost */ } }

/* ---------- drafts ---------- */
export interface Draft { text: string; attachments: Attachment[] }
const EMPTY: Draft = { text: '', attachments: [] }
interface Local {
  drafts: Record<string, Draft>
  pending: Record<string, { m: Message; replaces?: string }>   // sessionId -> the user's message until the engine confirms it
  newAccess: Access | null; newAgent: string | null; newPersona: string | null; newPreset: string | null; newGoal: string        // choices made before a session exists
  fullOk: string[]                                 // sessions where full access was confirmed
  plans: string[]                                  // answers written in Plan mode
  redirect: string | null                          // session whose request was denied to say something else instead
  second: Record<string, string[]>                 // answer id -> sessions holding second opinions
}
export const useLocal = create<Local>(() => ({ drafts: read('vc.drafts', {}), pending: {}, newAccess: null, newAgent: null, newPersona: null, newPreset: null, newGoal: '', fullOk: read('vc.fullOk', []), plans: read('vc.plans', []), redirect: null, second: read('vc.second', {}) }))
let saveT = 0
export function setDraft(key: string, d: Partial<Draft>) {
  useLocal.setState(s => {
    const next = { ...(s.drafts[key] ?? EMPTY), ...d }, { [key]: _old, ...rest } = s.drafts
    return { drafts: Object.fromEntries(Object.entries(next.text || next.attachments.length ? { ...rest, [key]: next } : rest).slice(-DRAFTS)) }
  })
  clearTimeout(saveT); saveT = window.setTimeout(() => write('vc.drafts', Object.fromEntries(Object.entries(useLocal.getState().drafts).slice(-60))), 400)
}
export const useDraft = (key: string) => useLocal(s => s.drafts[key] ?? EMPTY)
export const draftKey = (session: { id: string } | null, space: string) => session?.id ?? `new:${space}`

/* ---------- sending ---------- */
const upsert = (m: SessionMeta) => useStore.setState(s => ({ sessions: [m, ...s.sessions.filter(x => x.id !== m.id)].sort((a, b) => b.updatedAt - a.updatedAt) }))
const metaOf = ({ messages: _m, reverted: _r, ...m }: Session): SessionMeta => m

/** Shows the user's words at once while the AI starts; gives them back to the composer when starting fails. */
async function withPending(sid: string, text: string, attachments: Attachment[], run: () => Promise<void>, replaces?: string): Promise<boolean> {
  const before = new Set(useStore.getState().session?.messages.map(m => m.id))
  useLocal.setState(s => ({ pending: { ...s.pending, [sid]: { m: { id: 'pending', role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text }], attachments }, replaces } } }))
  await run()
  useLocal.setState(s => { const { [sid]: _p, ...pending } = s.pending; return { pending } })
  const st = useStore.getState()
  const ok = st.session?.id === sid ? st.session.messages.some(m => m.role === 'user' && !before.has(m.id)) : !!st.busy[sid]
  if (!ok && !useLocal.getState().drafts[sid]?.text) setDraft(sid, { text, attachments })
  return ok
}
export async function sendMessage(text: string, attachments: Attachment[]): Promise<boolean> {
  const st = useStore.getState(), from = draftKey(st.session, st.space)
  if (!st.modelKey) { st.toast('No AI is connected yet. Open Connections to check.', 'error'); return false }
  if (st.space === 'code' && !st.session && !st.project) { st.toast('Open a project folder first.', 'error'); return false }
  let s = st.session
  if (s && useCompacting.getState().runs[s.id]) { st.toast('The chat is being compacted. Send this when it is done.'); return false }
  setDraft(from, EMPTY)
  if (!s) {
    const { newAccess, newAgent, newPersona, newPreset, newGoal } = useLocal.getState(), code = st.space === 'code', mode = newAccess ?? startMode(st.settings)
    s = await st.guard(async () => {
      const c = await api.sessionCreate(st.space, code ? st.project!.path : undefined, code && st.useWorktree)
      const patch = { ...(code && mode !== c.access ? { access: mode } : {}), ...(code && newAgent ? { agent: newAgent } : {}), ...(newGoal ? { goal: newGoal } : {}), ...(newPersona ? { persona: newPersona } : {}), ...(newPreset ? { preset: newPreset } : {}) }
      return Object.keys(patch).length ? { ...c, ...(await api.sessionUpdate(c.id, patch)) } : c
    }) ?? null
    if (!s) { setDraft(from, { text, attachments }); return false }
    if (s.access === 'full') confirmFull(s.id)
    useLocal.setState({ newAccess: null, newAgent: null, newPersona: null, newPreset: null, newGoal: '' })
    useStore.setState({ session: s, view: 'session', useWorktree: false }); upsert(metaOf(s))
  }
  return withPending(s.id, text, attachments, () => useStore.getState().send(text, attachments))
}
export async function retryMessage(m: Message, modelKey?: string) {
  const s = useStore.getState().session; if (!s) return
  const u = s.messages.slice(0, s.messages.findIndex(x => x.id === m.id)).reverse().find(x => x.role === 'user'); if (!u) return
  await withPending(s.id, u.parts.map(p => (p.type === 'text' ? p.text : '')).join(''), u.attachments ?? [], () => useStore.getState().retry(m.id, modelKey), u.id)
}
export async function resendEdited(m: Message, text: string) {
  const s = useStore.getState().session; if (!s) return
  await withPending(s.id, text, m.attachments ?? [], () => useStore.getState().editAndResend(m.id, text), m.id)
}
export async function branchFrom(messageId: string) {
  const st = useStore.getState(), s = st.session; if (!s) return
  const f = await st.guard(() => api.sessionFork(s.id, messageId)); if (!f) return
  upsert(metaOf(f)); await st.openSession(f.id); st.toast('Branched. The original is unchanged.', 'ok')
}
export const markPlan = (id: string) => { if (useLocal.getState().plans.includes(id)) return; useLocal.setState(s => ({ plans: [...s.plans, id].slice(-200) })); write('vc.plans', useLocal.getState().plans) }
export const confirmFull = (id: string) => { useLocal.setState(s => ({ fullOk: [...new Set([...s.fullOk, id])].slice(-200) })); write('vc.fullOk', useLocal.getState().fullOk) }

/* ---------- side runs ---------- */
export interface SideRun { sessionId: string; modelKey: string; message: Message | null; busy: boolean; error?: string; startedAt: number; firstAt?: number }
export const useSide = create<{ runs: Record<string, SideRun> }>(() => ({ runs: {} }))
const patchRun = (id: string, fn: (r: SideRun) => SideRun) => useSide.setState(s => (s.runs[id] ? { runs: { ...s.runs, [id]: fn(s.runs[id]) } } : s))
let wired: Promise<unknown> | null = null
const wire = () => (wired ??= events.turn((e: TurnEvent) => {
  if (!useSide.getState().runs[e.sessionId]) return
  patchRun(e.sessionId, r => {
    const m = r.message ?? { id: e.messageId, role: 'assistant' as const, createdAt: Date.now(), parts: [], status: 'streaming' as const }
    if (m.id !== e.messageId) return r
    return { ...r, message: applyTurn(m, e), firstAt: r.firstAt ?? (e.type === 'text' ? Date.now() : undefined), busy: e.type === 'end' ? false : r.busy }
  })
}).catch(e => { wired = null; throw e }))
export async function startSide(sessionId: string, text: string, attachments: Attachment[], modelKey: string, effort?: string): Promise<void> {
  // Finished runs are saved as chats, so the oldest can go.
  const old = Object.values(useSide.getState().runs), drop = new Set(old.filter(r => !r.busy).slice(0, Math.max(0, old.length + 1 - SIDE_RUNS)).map(r => r.sessionId))
  useSide.setState(s => ({ runs: { ...Object.fromEntries(Object.entries(s.runs).filter(([k]) => !drop.has(k))), [sessionId]: { sessionId, modelKey, message: null, busy: true, startedAt: Date.now() } } }))
  try {
    await wire()
    const r = await api.turnStart({ sessionId, text, attachments, modelKey, effort })
    // Events can arrive first; keep what they already wrote and only add the model details.
    patchRun(sessionId, x => ({ ...x, message: x.message ? { ...r.assistant, ...x.message, modelName: x.message.modelName ?? r.assistant.modelName, brand: x.message.brand ?? r.assistant.brand } : r.assistant }))
  } catch (e) { patchRun(sessionId, x => ({ ...x, busy: false, error: e instanceof Error ? e.message : String(e) })) }
}
export const stopSide = (id: string) => useStore.getState().guard(() => api.turnCancel(id))
/** Opens a side run as a normal session, still streaming if it is. */
export async function adoptSide(id: string, title?: string) {
  const st = useStore.getState()
  const m = await st.guard(() => api.sessionUpdate(id, { archived: false, ...(title ? { title } : {}) })); if (!m) return
  upsert(m)
  if (useSide.getState().runs[id]?.busy) useStore.setState(s => ({ busy: { ...s.busy, [id]: true } }))
  await st.openSession(id)
}

/** Asks another AI the same question in its own archived session, so neither answer sees the other. */
export async function secondOpinion(answer: Message, modelKey: string) {
  const st = useStore.getState(), s = st.session; if (!s) return
  const i = s.messages.findIndex(m => m.id === answer.id), q = s.messages.slice(0, i).reverse().find(m => m.role === 'user'); if (!q) return
  const model = st.models.find(m => m.key === modelKey)
  const id = await st.guard(async () => {
    let f = await api.sessionFork(s.id, q.id)
    const last = f.messages[f.messages.length - 1]
    if (last?.role === 'user') f = await api.sessionTruncate(f.id, last.id)
    const m = await api.sessionUpdate(f.id, { title: `Second opinion: ${s.title || 'chat'}`, archived: true, modelKey, ...(s.space === 'code' ? { access: 'read' as const } : {}) })
    upsert(m); return f.id
  })
  if (!id) return
  useLocal.setState(x => ({ second: Object.fromEntries(Object.entries({ ...x.second, [answer.id]: [...(x.second[answer.id] ?? []), id] }).slice(-SECOND_OPINIONS)) })); write('vc.second', useLocal.getState().second)
  await startSide(id, q.parts.map(p => (p.type === 'text' ? p.text : '')).join(''), q.attachments ?? [], modelKey, model?.defaultEffort)
}
export function dropSecond(answerId: string, sessionId: string) {
  useLocal.setState(x => ({ second: { ...x.second, [answerId]: (x.second[answerId] ?? []).filter(s => s !== sessionId) } })); write('vc.second', useLocal.getState().second)
}

/* ---------- artifacts ---------- */
interface ArtifactState { list: Artifact[]; loaded: Record<string, boolean> }
export const useArtifacts = create<ArtifactState>(() => ({ list: [], loaded: {} }))
const putArtifact = (a: Artifact) => { useArtifacts.setState(s => ({ list: [a, ...s.list.filter(x => x.id !== a.id)].sort((x, y) => y.updatedAt - x.updatedAt) })); trimArtifacts() }
export const removeArtifact = (id: string) => useArtifacts.setState(s => ({ list: s.list.filter(x => x.id !== id) }))
export { putArtifact }
/** Without a screen that lists all of them, the newest, those of the open chat and the one on screen are enough. */
export function fewerArtifacts(s: ArtifactState, open: string | undefined, active: string | null | undefined, max: number): ArtifactState {
  return s.list.length <= max ? s : { loaded: open && (s.loaded[open] || s.loaded['*']) ? { [open]: true } : {}, list: s.list.filter((a, i) => i < max || a.sessionId === open || a.id === active) }
}
let lists = 0
function trimArtifacts() { const st = useStore.getState(); if (!lists) useArtifacts.setState(s => fewerArtifacts(s, st.session?.id, st.activeArtifact, ARTIFACTS)) }
/** For screens that list every artifact, with its contents: `useEffect(holdArtifacts, [])`. */
export function holdArtifacts() { lists++; return () => { lists--; trimArtifacts() } }
let artWired: Promise<unknown> | null = null
export async function loadArtifacts(sessionId?: string, force = false) {
  artWired ??= events.artifacts(putArtifact).catch(() => { artWired = null })
  const k = sessionId ?? '*', st = useArtifacts.getState()
  if (!force && (st.loaded[k] || st.loaded['*'])) return
  const l = await api.artifactsList(sessionId), ids = new Set(l.map(a => a.id))
  useArtifacts.setState(s => ({ loaded: { ...s.loaded, [k]: true }, list: [...l, ...(sessionId ? s.list.filter(a => !ids.has(a.id)) : [])].sort((a, b) => b.updatedAt - a.updatedAt) }))
  if (sessionId) trimArtifacts()
}
export function useSessionArtifacts(sessionId: string | undefined): Artifact[] {
  const list = useArtifacts(s => s.list)
  useEffect(() => { if (sessionId) loadArtifacts(sessionId).catch(() => { /* the gallery shows the error; chips simply stay hidden */ }) }, [sessionId])
  return useMemo(() => (sessionId ? list.filter(a => a.sessionId === sessionId) : []), [list, sessionId])
}
export const openArtifact = (id: string | null) => useStore.setState({ activeArtifact: id })

/* ---------- project files, undo points ---------- */
const files = new Lru<string, Promise<string[]>>('project files', FILE_LISTS)
let fsWired = false
export function projectFiles(root: string): Promise<string[]> {
  if (!fsWired) { fsWired = true; events.fs(() => files.clear()).catch(() => { fsWired = false }) }
  let p = files.get(root)
  if (!p) { p = api.fsFiles(root); p.catch(() => files.delete(root)); files.set(root, p) }
  return p
}
export const rootOf = (s: SessionMeta | null, project: { path: string } | null) => s?.worktree?.path ?? s?.project ?? project?.path ?? null

const cps = create<{ id: string; list: Checkpoint[] }>(() => ({ id: '', list: [] }))
const noCps: Checkpoint[] = []
export const loadCheckpoints = (id: string) => api.checkpointList(id).then(list => cps.setState({ id, list }), () => cps.setState({ id, list: [] }))   // without undo points their buttons are simply absent
export const useCheckpoints = (id: string | undefined) => cps(s => (id && s.id === id ? s.list : noCps))

/* ---------- small helpers ---------- */
/** Web pages open in Eye, the built-in browser; `outside` and other kinds of links (mail) use the PC's own apps. */
export const openLink = (u: string, outside = false) => {
  const url = safeUrl(u); if (!url) return
  if (!outside && /^https?:/i.test(url)) return void import('./preview').then(p => p.showInEye(url))
  void useStore.getState().guard(async () => { if (isTauri()) await openUrl(url); else window.open(url, '_blank', 'noopener') })
}
export const copyText = (t: string, what = 'Copied') => useStore.getState().guard(async () => { await navigator.clipboard.writeText(t); useStore.getState().toast(what, 'ok') })
/** Pictures pasted or dropped in this run are shown from memory while there is room; others through the asset protocol. */
const thumbs = new Lru<string, { url: string; size: number }>('pictures', THUMBS, { bytes: THUMB_BYTES, sizeOf: t => t.size, gone: t => URL.revokeObjectURL(t.url) })
export const keepThumb = (path: string, f: File) => thumbs.set(path, { url: URL.createObjectURL(f), size: f.size })
export const thumbOf = (a: Attachment) => thumbs.get(a.path)?.url ?? (isTauri() ? convertFileSrc(a.path) : '')
export function useNow(active: boolean, every = 1000) {
  const [now, set] = useState(Date.now)
  useEffect(() => { if (!active) return; set(Date.now()); const t = setInterval(() => set(Date.now()), every); return () => clearInterval(t) }, [active, every])
  return now
}
export const focusComposer = () => requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>('.ch-composer textarea')].find(e => e.getClientRects().length)?.focus({ preventScroll: true }))
