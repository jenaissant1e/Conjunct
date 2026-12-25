import { create } from 'zustand'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Circle } from '../lib/types'
import { type Doing, NOTHING, type Share, statusOf } from './logic'

const KEPT = 'friends.share', st = () => useStore.getState()
const load = (): Share => { try { return { ...NOTHING, ...JSON.parse(localStorage.getItem(KEPT) ?? '{}') } } catch { return NOTHING } }
interface F { circle: Circle | null; error: string; open: boolean; share: Share }
export const useFriends = create<F>(() => ({ circle: null, error: '', open: false, share: load() }))
export const openFriends = (open = true) => { useFriends.setState({ open }); if (open) void refresh() }

let known: Set<string> | null = null
function take(circle: Circle) {
  const asks = circle.list.filter(f => f.state === 'asks')
  if (known) for (const f of asks) if (!known.has(f.id)) st().toast(`${f.name || f.handle} wants to be friends`)
  known = new Set(asks.map(f => f.id)); useFriends.setState({ circle, error: '' })
}
export async function refresh() { try { take(await api.friendsGet()) } catch (e) { useFriends.setState({ error: String(e) }) } }
/** Runs a change and shows the new list. True when it worked. */
export async function act(f: () => Promise<Circle>): Promise<boolean> { const c = await st().guard(f); if (c) take(c); return !!c }
export async function leave() { await st().guard(async () => { await api.friendsLeave(); known = null; sent = ''; useFriends.setState({ circle: { me: null, list: [] } }) }) }

/** What the user is doing now: the open session, or else one that is still being answered. */
function doing(): Doing | null {
  const s = st(), id = Object.keys(s.busy).find(k => s.busy[k]), m = s.session ?? s.sessions.find(x => x.id === id); if (!m) return null
  return { kind: m.space, ai: s.models.find(x => x.key === m.modelKey)?.name ?? null, project: m.project?.split(/[\\/]/).filter(Boolean).pop() ?? null }
}
let since = new Date().toISOString(), was = '', sent = '', at = 0
export async function tell(now = false) {
  const { circle, share } = useFriends.getState(); if (!circle?.me) return
  const d = doing(), k = JSON.stringify(d); if (k !== was) { was = k; since = new Date().toISOString() }
  const status = statusOf(share, d, since), text = JSON.stringify(status)
  // Something new goes out at once; otherwise a sign of life every 50 seconds.
  if (!now && text === sent && (!status || Date.now() - at < 50_000)) return
  try { await api.friendsStatus(status); sent = text; at = Date.now() } catch { /* tried again soon */ }
}
export function setShare(p: Partial<Share>) { const share = { ...useFriends.getState().share, ...p }; useFriends.setState({ share }); try { localStorage.setItem(KEPT, JSON.stringify(share)) } catch { /* only for now */ } }
let on = false
export function watchFriends() {
  if (on) return; on = true
  void refresh().then(() => tell(true))
  setInterval(() => void tell(), 10_000)
  setInterval(() => { const f = useFriends.getState(); if (f.circle?.me && (document.visibilityState === 'visible' || f.open)) void refresh() }, 25_000)
}
