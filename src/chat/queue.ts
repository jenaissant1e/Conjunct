// Sends queued messages when it is their turn. What is waiting lives in the core (queues.json); this file only decides when.
import { create } from 'zustand'
import { api, events } from '../lib/api'
import type { QueuedMessage } from '../lib/ipc'
import { inFlight, turnHooks, useStore } from '../lib/store'
import type { Attachment, Message } from '../lib/types'
import { useCompacting } from './compacting'
import { textOf } from './logic/parts'

const NONE: QueuedMessage[] = []
export const useQueue = create<{ lists: Record<string, QueuedMessage[]> }>(() => ({ lists: {} }))
export const useQueued = (sid: string | undefined) => useQueue(s => (sid ? s.lists[sid] : undefined) ?? NONE)

const app = useStore.getState
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const show = (sid: string, l: QueuedMessage[]) => useQueue.setState(s => { const { [sid]: _old, ...lists } = s.lists; return { lists: l.length ? { ...lists, [sid]: l } : lists } })
const listOf = (sid: string) => useQueue.getState().lists[sid] ?? NONE
/** Runs one change; the new list is shown at once, not only when the event arrives. */
const change = async (sid: string, fn: () => Promise<QueuedMessage[]>) => { const l = await app().guard(fn); if (l) show(sid, l); return l }

/** Which message in the chat came from which queued one, while that still matters. */
const sent = new Map<string, { item: string; user: string }>()      // reply id -> …
const failed = new Map<string, { user: string; reply: string }>()   // queued id -> what it left in the chat
const outcome = new Map<string, string | undefined>()               // chat -> how its last reply ended
const sending = new Set<string>(), pumping = new Set<string>()

const partnerOf = (sid: string) => { const { session, duo, sessions } = app(); return session?.id === sid ? duo?.id : sessions.find(m => m.id === sid)?.partner }
/** The chat a reply counts for: the second AI answers for the first one's chat. */
const chatOf = (sid: string) => { const { session, duo, sessions } = app(); return duo?.id === sid && session ? session.id : sessions.find(m => m.partner === sid)?.id ?? sid }
const isBusy = (sid: string) => { const { busy } = app(), p = partnerOf(sid); return !!busy[sid] || !!(p && busy[p]) }
/** Is there room for one more reply in this chat? */
function room(sid: string): boolean {
  if (useCompacting.getState().runs[sid]) return false
  const p = partnerOf(sid), most = app().settings?.maxConcurrentRequests ?? 1
  if (!isBusy(sid)) return true
  // The second AI takes one message at a time; and a reply that is only just starting is not counted yet.
  return !(p && app().busy[p]) && inFlight(sid) > 0 && inFlight(sid) < most
}

const loading = new Map<string, Promise<void>>()
/** Reads a chat's queue once. What was on its way when the window closed waits again. */
export function loadQueue(sid: string): Promise<void> {
  const old = loading.get(sid); if (old) return old
  const p = (async () => {
    try {
      let l = await api.queueList(sid)
      for (const m of l.filter(m => m.status === 'sending' && !sending.has(m.id))) l = await api.queueStatus(m.id, 'queued')
      if (l.some(m => m.status === 'sent') && !isBusy(sid)) l = await api.queueSettle(sid)
      show(sid, l)
    } catch (e) { loading.delete(sid); app().toast(why(e), 'error') }
  })()
  loading.set(sid, p); return p
}

/** Takes out what a failed try left in the chat, so that trying again does not say it twice. */
async function clearFailed(sid: string, item: string) {
  const f = failed.get(item); failed.delete(item)
  if (!f || isBusy(sid)) return
  const s = await api.sessionGet(sid), l = s.messages
  if (l[l.length - 1]?.id !== f.reply || l[l.length - 2]?.id !== f.user) return
  const t = await api.sessionTruncate(sid, f.user)
  if (app().session?.id === sid) useStore.setState({ session: t })
}

async function sendItem(sid: string, m: QueuedMessage): Promise<boolean> {
  sending.add(m.id)
  try {
    if (!(await change(sid, () => api.queueStatus(m.id, 'sending')))) return false
    try {
      await clearFailed(sid, m.id)
      const r = await app().sendTo(sid, m.text, m.attachments)
      sent.set(r.assistant.id, { item: m.id, user: r.user.id })
      // A reply can be over before we hear that it began.
      const over = early.get(r.assistant.id); early.delete(r.assistant.id)
      await change(sid, () => api.queueStatus(m.id, 'sent'))
      if (over) ended(over.sid, over.m)
      return true
    } catch (e) { await change(sid, () => api.queueStatus(m.id, 'failed', why(e))); return false }
  } finally { sending.delete(m.id) }
}

/** Sends from the front of the queue while there is room. Stops at the first one that can't be sent. */
async function pump(sid: string) {
  if (pumping.has(sid)) return
  pumping.add(sid)
  try {
    await loadQueue(sid)
    for (;;) {
      const m = room(sid) ? listOf(sid).find(x => x.status === 'queued') : undefined
      if (!m || !(await sendItem(sid, m))) break
    }
  } finally { pumping.delete(sid) }
}

const early = new Map<string, { sid: string; m: Message }>()
function ended(sid: string, m: Message) {
  const chat = chatOf(sid), mine = sent.get(m.id)
  if (sid === chat) outcome.set(chat, m.status)
  if (mine) {
    sent.delete(m.id)
    if (m.status === 'error' && !textOf(m).trim()) {
      failed.set(mine.item, { user: mine.user, reply: m.id })
      void change(chat, () => api.queueStatus(mine.item, 'failed', m.error ?? 'The AI could not answer.'))
    }
  } else if (sending.size && sid === chat) early.set(m.id, { sid, m })
  if (isBusy(chat)) { if (outcome.get(chat) === 'done') void pump(chat); return }
  early.clear()
  void (async () => {
    if (listOf(chat).some(x => x.status === 'sent')) await change(chat, () => api.queueSettle(chat))
    // After a stop or an error the rest waits for the user: Flush, Send now or the next message.
    if (outcome.get(chat) === 'done') await pump(chat)
  })()
}

/** Stops every reply in the chat the normal way and waits until they have really ended. */
export async function halt(sid: string): Promise<boolean> {
  const p = partnerOf(sid), all = [sid, p].filter((x): x is string => !!x && app().busy[x])
  await Promise.all(all.map(id => app().guard(() => api.turnCancel(id))))
  for (let i = 0; i < 200 && isBusy(sid); i++) await new Promise(r => setTimeout(r, 50))
  return !isBusy(sid)
}

/* ---------- what the strip and the composer call ---------- */
/** False when it could not be saved, so the composer keeps the words. */
export async function enqueue(sid: string, text: string, attachments: Attachment[]): Promise<boolean> {
  await loadQueue(sid)
  const ok = !!(await change(sid, () => api.queuePush(sid, text, attachments)))
  if (ok && (app().settings?.maxConcurrentRequests ?? 1) > 1 && isBusy(sid)) void pump(sid)
  // The reply may have ended while this was being saved.
  else if (ok && !isBusy(sid) && outcome.get(sid) === 'done') void pump(sid)
  return ok
}
export async function sendNow(sid: string, id: string) {
  if (!(await change(sid, () => api.queuePromote(id)))) return
  // Holds the pump, so nothing else slips in between the stop and this message.
  while (pumping.has(sid)) await new Promise(r => setTimeout(r, 20))
  pumping.add(sid)
  try {
    if (isBusy(sid) && !(await halt(sid))) return app().toast('The current reply did not stop. Try again in a moment.', 'error')
    const m = listOf(sid).find(x => x.id === id); if (m) await sendItem(sid, m)
  } finally { pumping.delete(sid) }
}
/** Only a message that failed: it goes out now when the chat is free, otherwise when its turn comes. */
export async function retryQueued(sid: string, id: string) { if (await change(sid, () => api.queueStatus(id, 'queued'))) { if (!isBusy(sid)) outcome.set(sid, 'done'); await pump(sid) } }
export const editQueued = (sid: string, id: string, text: string) => change(sid, () => api.queueEdit(id, text))
export const removeQueued = (sid: string, id: string) => { failed.delete(id); return change(sid, () => api.queueRemove(id)) }
export const reorderQueue = (sid: string, ids: string[]) => change(sid, () => api.queueReorder(sid, ids))
export const clearQueue = (sid: string) => change(sid, () => api.queueClear(sid))
export async function flushQueue(sid: string) { if (await change(sid, () => api.queueFlush(sid))) { outcome.set(sid, 'done'); await pump(sid) } }

export async function startQueue() {
  turnHooks.ended = ended
  // Answered again from the chat itself: the queue need not try any more.
  turnHooks.dropped = (sid, user) => { for (const [id, f] of failed) if (f.user === user) void removeQueued(sid, id) }
  turnHooks.deleted = sid => { loading.delete(sid); outcome.delete(sid); if (listOf(sid).length) void change(sid, () => api.queueClear(sid)) }
  await events.queue(e => show(e.conversation_id, e.items))
}
