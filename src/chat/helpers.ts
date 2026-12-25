// Which agents work for which conversation, kept up to date while something happens there.
import { create } from 'zustand'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Helper, Message } from '../lib/types'
import * as T from '../code/tabs'
import { showTab } from '../panel/state'
import { questionsIn } from './logic/questions'
import { ACTIVE, helpersIn } from './logic/steps'

interface H { by: Record<string, Helper[]>; asks: Record<string, boolean>; shown: { session: string; id: string } | null }   // asks: a finished reply there waits for an answer
export const useHelpers = create<H>(() => ({ by: {}, asks: {}, shown: null }))
const NONE: Helper[] = []
export const useHelpersOf = (session: string | undefined) => useHelpers(s => (session && s.by[session]) || NONE)
const same = (a: Helper[], b: Helper[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.state === b[i].state && x.step === b[i].step && x.name === b[i].name && x.updatedAt === b[i].updatedAt)
function put(session: string, l: Helper[]) {
  const old = useHelpers.getState().by[session] ?? NONE
  if (!same(old, l)) useHelpers.setState(s => ({ by: { ...s.by, [session]: l } }))
}
const swarms = (id: string) => !!useStore.getState().sessions.find(s => s.id === id)?.modelKey?.startsWith('antigravity:')
const reading = new Set<string>()
async function read(id: string) {
  if (reading.has(id)) return; reading.add(id)
  try {
    const st = useStore.getState(), own = st.session?.id === id ? helpersIn(st.session.messages) : (useHelpers.getState().by[id] ?? NONE).filter(h => h.id.startsWith('tool:'))
    put(id, [...own, ...(swarms(id) ? await api.helpersList(id) : NONE)])
  } catch { /* the chat itself is what matters */ } finally { reading.delete(id) }
}
/** Opens an agent beside its conversation. */
export async function openHelper(session: string, id: string) {
  const st = useStore.getState()
  if (st.session?.id !== session) await st.openSession(session)
  useHelpers.setState({ shown: { session, id } }); showTab(T.AGENTS)
}
/** After a reply: does it wait for the user? */
export function noteQuestions(session: string, m: Message) {
  const asks = !!questionsIn(m)
  if (!!useHelpers.getState().asks[session] !== asks) useHelpers.setState(s => ({ asks: { ...s.asks, [session]: asks } }))
}
let on = false
export function watchHelpers() {
  if (on) return; on = true
  const tick = () => {
    if (document.hidden) return
    const { busy, session } = useStore.getState(), { by } = useHelpers.getState()
    for (const id of new Set([...Object.keys(busy).filter(x => busy[x]), ...Object.keys(by).filter(x => by[x].some(ACTIVE)), ...(session && !by[session.id] ? [session.id] : [])])) void read(id)
  }
  setInterval(tick, 2500)
  useStore.subscribe((s, p) => {
    if (s.session?.id !== p.session?.id && s.session) void read(s.session.id)
    if (s.busy === p.busy) return
    const { asks } = useHelpers.getState()
    for (const id of Object.keys(s.busy)) if (s.busy[id] !== p.busy[id]) { void read(id); if (s.busy[id] && asks[id]) useHelpers.setState(h => ({ asks: { ...h.asks, [id]: false } })) }
  })
}
