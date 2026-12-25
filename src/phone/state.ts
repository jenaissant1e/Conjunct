import { create } from 'zustand'
import { useHelpers } from '../chat/helpers'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import { askIn, choicesOf, mayWrite, pageOf } from './logic'

const KEPT = 'phone.settings'
interface Kept { on: boolean; control: boolean }
const load = (): Kept => { try { const j = JSON.parse(localStorage.getItem(KEPT) ?? '{}'); return { on: j.on === true, control: j.control === true } } catch { return { on: false, control: false } } }
export const usePhone = create<Kept>(load)
export function setPhone(p: Partial<Kept>) { usePhone.setState(p); const { on, control } = usePhone.getState(); try { localStorage.setItem(KEPT, JSON.stringify({ on, control })) } catch { /* off again next time */ } }

async function work(raw: unknown): Promise<unknown> {
  const a = askIn(raw), st = useStore.getState(), control = usePhone.getState().control; if (!a) throw 'This is not something your phone can do.'
  if (a.op === 'list') { const { asks } = useHelpers.getState(); return { name: st.settings?.profile.name, chats: st.sessions.filter(s => !s.archived && !s.partnerOf && s.messageCount > 0).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, 40).map(s => ({ id: s.id, title: s.title || 'New session', at: s.updatedAt, busy: !!st.busy[s.id], asks: !!asks[s.id] || st.permissions.some(p => p.sessionId === s.id), ai: st.models.find(m => m.key === s.modelKey)?.name ?? '', brand: s.brand ?? 'api', folder: s.project?.split(/[\\/]/).filter(Boolean).pop() ?? '' })) } }
  const meta = st.sessions.find(s => s.id === a.id); if (!meta) throw 'That chat no longer exists.'
  const ask = st.permissions.find(p => p.sessionId === a.id), here = st.session?.id === a.id
  // An open chat uses what is chosen in the window, the others what was saved with them.
  const key = here ? st.modelKey : meta.modelKey ?? st.modelKey, effort = here ? st.effort : meta.effort
  switch (a.op) {
    case 'chat': { const full = st.session?.id === a.id ? st.session : await api.sessionGet(a.id); return pageOf({ ...meta, access: full.access }, full.messages, !!st.busy[a.id], ask, control, st.models.find(m => m.key === key), effort) }
    case 'models': return choicesOf(st.models, st.settings?.favorites ?? [], key, effort)
    case 'model': {
      const no = mayWrite(here && st.session ? st.session : meta, control); if (no) throw no
      const m = st.models.find(x => x.key === a.key); if (!m) throw 'That AI is not connected on your PC right now.'
      if (a.effort && !m.efforts.includes(a.effort)) throw 'That AI does not have this thinking level.'
      if (here) st.selectModel(m.key, a.effort); else await st.patchSession(a.id, { modelKey: m.key, effort: a.effort ?? m.defaultEffort })
      return true
    }
    case 'stop': await api.turnCancel(a.id); return true
    case 'send': { const no = mayWrite(st.session?.id === a.id ? st.session : meta, control); if (no) throw no; if (st.busy[a.id]) throw 'The AI is still replying. Wait or stop it first.'; void st.sendTo(a.id, a.text, []).catch(e => useStore.getState().toast(String(e), 'error')); return true }
    case 'allow': case 'deny': {
      if (!ask || ask.requestId !== a.request) throw 'That question was already answered.'
      if (a.op === 'allow' && !control) throw 'Approving from the phone is switched off in Conjunct: Settings > Phone.'
      const o = ask.options.find(x => x.kind === (a.op === 'allow' ? 'allow_once' : 'reject_once')) ?? (a.op === 'deny' ? ask.options.find(x => x.kind.startsWith('reject')) : undefined)
      if (o) await st.replyPermission(ask, o.id); else if (a.op === 'deny') await api.turnCancel(a.id); else throw 'This one can only be answered on the PC.'
      return true
    }
  }
}
let on = false
export function watchPhone() {
  if (on) return; on = true
  void events.phone(e => { void work(e.q).then(a => ({ a }), x => ({ e: x instanceof Error ? x.message : String(x) })).then(r => api.phoneAnswer(e.id, r)) })
  if (usePhone.getState().on) void api.phoneSet(true).catch(() => {})
}
