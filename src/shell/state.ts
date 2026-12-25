import type { ProviderId } from '../lib/types'
import { api } from '../lib/api'
import { create } from 'zustand'
import { clampSide, readLast, SIDE_DEFAULT, writeLast } from './side'
import { useStore, type View } from '../lib/store'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
export type SettingsTab = 'profile' | 'connections' | 'usage' | 'appearance' | 'defaults' | 'permissions' | 'capabilities' | 'memory' | 'prompts' | 'plugins' | 'code' | 'phone' | 'shortcuts' | 'updates'
export const useShell = create<{ paletteMode: 'all' | 'files'; settingsOpen: boolean; settingsTab: SettingsTab; settingsFocus: { title: string } | null; sidebarWidth: number }>(() => ({ paletteMode: 'all', settingsOpen: false, settingsTab: 'profile', settingsFocus: null, sidebarWidth: SIDE_DEFAULT }))
/** Shown at once, and kept in the settings when the hand rests. */
let wide = 0
export function setSidebarWidth(n: number) {
  const sidebarWidth = clampSide(n); useShell.setState({ sidebarWidth }); clearTimeout(wide)
  wide = window.setTimeout(() => void useStore.getState().patchSettings({ sidebarWidth }), 200)
}
const OLD_WIDTH = 'vc.sidebar'
/** At start: the width from the settings (or from where older versions kept it), and the conversation that was open. */
export async function restoreSide() {
  const st = useStore.getState(), old = Number(localStorage.getItem(OLD_WIDTH))
  if (old) { setSidebarWidth(old); localStorage.removeItem(OLD_WIDTH) } else useShell.setState({ sidebarWidth: clampSide(st.settings?.sidebarWidth ?? SIDE_DEFAULT) })
  const last = readLast()
  if (last && last.space !== st.space) st.setSpace(last.space)
  if (last?.id && st.sessions.some(s => s.id === last.id)) await st.openSession(last.id)
  let id = useStore.getState().session?.id ?? null, space = useStore.getState().space
  useStore.subscribe(s => { const now = s.opening ?? s.session?.id ?? null; if (now !== id || s.space !== space) { id = now; space = s.space; writeLast({ id, space }) } })
}
export const openPalette = (paletteMode: 'all' | 'files') => { useShell.setState({ paletteMode, settingsOpen: false }); useStore.setState({ paletteOpen: true }) }
/** `title` = a title from settings/common INDEX to scroll to. */
export const openSettings = (settingsTab: SettingsTab = useShell.getState().settingsTab, title?: string) => { useStore.setState({ paletteOpen: false }); useShell.setState({ settingsOpen: true, settingsTab, settingsFocus: title ? { title } : null }) }
export const closeSettings = () => useShell.setState({ settingsOpen: false })
/** From a setting to the screen it belongs to. */
export const leaveSettings = (v: View) => { closeSettings(); useStore.getState().setView(v) }
/** Back to the conversation (or the start screen) of the current space. */
export const goWork = () => { const s = useStore.getState(); s.setView(s.session ? 'session' : 'home') }
export const isWork = (v: View) => v === 'home' || v === 'session'
export const openWeb = (url: string) => (isTauri() ? openUrl(url) : Promise.resolve(void window.open(url, '_blank', 'noopener')))
/** Folder the open Code session really works in. */
export const workRoot = () => { const s = useStore.getState(); return s.session?.space === 'code' ? s.session.worktree?.path ?? s.session.project ?? s.project?.path : s.project?.path }
export function ago(t: number) {
  const m = Math.round((Date.now() - t) / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  if (m < 60 * 24) return `${Math.round(m / 60)}h`
  const d = Math.round(m / 1440); return d < 7 ? `${d}d` : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}
export function until(t: number) {
  const m = Math.max(0, Math.round((t - Date.now()) / 60_000)), at = new Date(t)
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (m < 1) return 'resetting now'
  if (m < 60) return `resets in ${m} min, at ${time}`
  if (m < 24 * 60) return `resets in ${Math.floor(m / 60)} h ${m % 60} min, at ${time}`
  return `resets ${at.toLocaleDateString(undefined, { weekday: 'long' })} at ${time}`
}
/** Where each AI's own program comes from. */
export const GET: Record<ProviderId, string> = { opencode: 'https://opencode.ai/download', antigravity: 'https://antigravity.google/docs/cli', claude: 'https://claude.com/download', codex: 'https://developers.openai.com/codex/cli' }
/** All but OpenCode have an official installer we can start; that one has a download page. */
export const canInstall = (id: ProviderId) => id !== 'opencode'
export const getProvider = (id: ProviderId) => (canInstall(id) ? api.providerInstall(id) : openWeb(GET[id]))
