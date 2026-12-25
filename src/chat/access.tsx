import { ListChecks, Hand, FilePen, Zap, Check, type LucideIcon } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Access } from '../lib/types'
import { confirm } from '../ui'
import { useLocal } from './local'
import { accessNote, MODES, startMode } from './logic/access'
export const MODE_ICON: Record<Access, LucideIcon> = { read: ListChecks, ask: Hand, edits: FilePen, full: Zap }
const undoOn = () => useStore.getState().settings?.capabilities?.checkpoints !== false
export const askFull = () => confirm({ title: 'Give full access?', action: 'Give full access', body: <><p>In this session the AI can change and delete files and run any command on this PC without asking you. Your deny and ask rules still count.</p><p>{undoOn() ? 'File changes in the project can be undone here. What a command does outside the project cannot.' : 'Checkpoints are off, so its changes cannot be undone here.'}</p></> })

/** Mode of the open session, or the one the next session starts with. */
export const currentAccess = (): Access => { const s = useStore.getState(); return s.session?.access ?? useLocal.getState().newAccess ?? startMode(s.settings) }
export function useAccess() {
  const open = useStore(s => s.session?.access), fresh = useLocal(s => s.newAccess), start = useStore(s => startMode(s.settings)), access = open ?? fresh ?? start
  const provider = useStore(s => s.models.find(m => m.key === s.modelKey)?.provider), undo = useStore(s => s.settings?.capabilities?.checkpoints !== false)
  return { access, note: accessNote(access, provider, undo), provider, undo }
}
/** Rules can change in the core (Always allow), so the copy here is read again. */
export const refreshSettings = async () => { try { useStore.setState({ settings: await api.settingsGet() }) } catch { /* the next read or save reports it */ } }

export function ModeList({ value, onPick, modes = MODES }: { value: Access; onPick: (a: Access) => void; modes?: typeof MODES }) {
  const { provider, undo } = useAccess()
  return <div role="radiogroup" aria-label="Permission mode">{modes.map(m => { const Icon = MODE_ICON[m.id], on = m.id === value, note = accessNote(m.id, provider, undo); return (
    <button key={m.id} type="button" role="radio" aria-checked={on} data-autofocus={on || undefined} className={m.id === 'full' ? 'ch-opt is-full' : 'ch-opt'} onClick={() => onPick(m.id)}><Icon size={16} aria-hidden /><span><b>{m.label}</b><small>{m.text}</small>{note && <small>{note}</small>}</span>{on && <Check size={14} aria-hidden />}</button>
  ) })}</div>
}
