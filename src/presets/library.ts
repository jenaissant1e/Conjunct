// The prompt library: presets the user can make the system prompt of a chat. Everything stays on this PC.
import { create } from 'zustand'
import { isTauri } from '@tauri-apps/api/core'
import { open as pickFile, save as pickTarget } from '@tauri-apps/plugin-dialog'
import { api, events } from '../lib/api'
import type { Preset, PresetImport } from '../lib/ipc'
import { useStore } from '../lib/store'
import { useLocal } from '../chat/local'

export const usePresets = create<{ list: Preset[] | null; error: string; picked: string | null }>(() => ({ list: null, error: '', picked: null }))
const app = useStore.getState
export async function loadPresets() {
  try { usePresets.setState({ list: await api.presetList(), error: '' }) } catch (e) { usePresets.setState({ error: e instanceof Error ? e.message : String(e) }) }
}
let asked = false
export const needPresets = () => { if (!asked) { asked = true; void events.presets(list => usePresets.setState({ list, error: '' })); void loadPresets() } }

/** The preset of the open chat, or the one chosen for the next new chat. */
export const useActivePreset = (): Preset | null => {
  const fresh = useLocal(s => s.newPreset), id = useStore(s => (s.session ? s.session.preset : fresh)) ?? null
  return usePresets(s => (id ? s.list?.find(p => p.id === id) : undefined) ?? null)
}
/** Makes it the system prompt from the next message on; a reply being written is not touched. `null` takes it off. */
export function applyPreset(id: string | null): Promise<void> {
  const s = app().session; if (!s) { useLocal.setState({ newPreset: id }); return Promise.resolve() }
  return (saving = saving.then(() => save(s.id, id)))
}
/** One at a time, so that the last choice is also the last one saved. */
let saving: Promise<void> = Promise.resolve()
async function save(sid: string, id: string | null) {
  const m = await app().guard(() => api.sessionUpdate(sid, { preset: id })); if (!m) return
  const put = <T extends { id: string }>(x: T): T => (x.id === m.id ? { ...x, preset: m.preset } : x)
  useStore.setState(x => ({ session: x.session && put(x.session), sessions: x.sessions.map(put) }))
}
export const showPreset = (id: string) => { usePresets.setState({ picked: id }); app().setView('presets') }

const FILES = [{ name: 'Preset library', extensions: ['json'] }]
const needsApp = () => { if (!isTauri()) throw new Error('Choosing files needs the desktop app.') }
export const importPresets = (): Promise<PresetImport | null | undefined> => app().guard(async () => {
  needsApp(); const path = await pickFile({ title: 'Import presets', filters: FILES }); return typeof path === 'string' ? api.presetImport(path) : null
})
export const exportPresets = () => app().guard(async () => {
  needsApp(); const path = await pickTarget({ title: 'Export presets', defaultPath: 'presets.json', filters: FILES })
  if (path) { await api.presetExport(path); app().toast('Presets exported.', 'ok') }
})
