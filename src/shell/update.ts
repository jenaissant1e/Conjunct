// Looks for a new version now and then, and carries out the update.
import { create } from 'zustand'
import { isTauri } from '@tauri-apps/api/core'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Release } from '../lib/types'
import { confirm } from '../ui'

interface U { found: Release | null; state: 'idle' | 'checking' | 'loading'; progress: number; checked: number }
export const useUpdate = create<U>(() => ({ found: null, state: 'idle', progress: 0, checked: 0 }))
const HOURS = 6 * 3_600_000
export const megabytes = (n: number) => `${Math.max(1, Math.round(n / 1_000_000))} MB`

/** `loud`: the user asked, so a problem is shown. In the background it just tries again later. */
export async function checkUpdate(loud = false) {
  if (useUpdate.getState().state !== 'idle') return
  useUpdate.setState({ state: 'checking' })
  try { useUpdate.setState({ found: await api.releaseCheck(), checked: Date.now() }) } catch (e) { if (loud) useStore.getState().toast(String(e), 'error') } finally { useUpdate.setState({ state: 'idle' }) }
}
export async function installUpdate() {
  const { found, state } = useUpdate.getState(); if (!found || state !== 'idle') return
  const s = useStore.getState(), replying = Object.values(s.busy).some(Boolean)
  if (!(await confirm({ title: `Update to Conjunct ${found.version}?`, action: 'Update', body: `It downloads ${megabytes(found.size)}, then Conjunct closes and the setup opens. Your chats and settings stay.${replying ? ' A reply is still being written and will stop.' : ''}` }))) return
  useUpdate.setState({ state: 'loading', progress: 0 })
  await s.guard(() => api.releaseInstall())
  useUpdate.setState({ state: 'idle' })
}
/** The card that tells about a new version comes once for each; the button in the title bar stays. */
const SEEN = 'update.seen'
export const useNotice = create<{ hidden: string | null }>(() => { let hidden: string | null = null; try { hidden = localStorage.getItem(SEEN) } catch { /* shown again then */ } return { hidden } })
export const hideNotice = (version: string) => { useNotice.setState({ hidden: version }); try { localStorage.setItem(SEEN, version) } catch { /* shown again next time */ } }
let on = false
export function watchUpdates() {
  if (on) return; on = true
  void events.update(e => useUpdate.setState({ progress: e.progress }))
  setTimeout(() => void checkUpdate(), isTauri() ? 15_000 : 0); setInterval(() => void checkUpdate(), HOURS)
}
