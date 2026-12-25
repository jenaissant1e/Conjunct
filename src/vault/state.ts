import { useCallback, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { NoteMeta, VaultInfo } from '../lib/types'

/** Survives leaving and coming back to the vault. `project` null = follow the open project (Personal in the Chat space). */
interface V { project: string | null; note: string | null; tab: 'notes' | 'graph'; mode: 'read' | 'write'; side: boolean; focus: string | null; set(p: Partial<Omit<V, 'set'>>): void }
export const useVaultUi = create<V>(set => ({ project: null, note: null, tab: 'notes', mode: 'read', side: innerWidth > 1180, focus: null, set }))

export const same = (a: string, b: string) => a.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase() === b.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
/** Opens the vault on one note from anywhere in the app. `path` may be a note id or a full file path. */
export function openNote(project: string, path: string) {
  useVaultUi.getState().set({ project, note: path.replace(/\\/g, '/'), tab: 'notes', mode: 'read' })
  useStore.getState().setView('vault')
}
export const matchNote = (notes: NoteMeta[], id: string) => { const l = id.toLowerCase(); return notes.find(n => n.id.toLowerCase() === l) ?? notes.find(n => l.endsWith('/' + n.id.toLowerCase())) }

export function useVault(project: string) {
  const [notes, setNotes] = useState<NoteMeta[] | null>(null), [info, setInfo] = useState<VaultInfo | null>(null), [error, setError] = useState(''), [version, bump] = useState(0), seq = useRef(0)
  const refresh = useCallback(async () => {
    const n = ++seq.current
    try { const l = await api.vaultList(project); if (n === seq.current) { setNotes(l); setError(''); bump(v => v + 1) } return l } catch (e) { if (n === seq.current) setError(String(e instanceof Error ? e.message : e)); return null }
  }, [project])
  useEffect(() => {
    setNotes(null); setInfo(null); setError(''); void refresh()
    let live = true
    api.vaultInfo(project).then(i => { if (live) setInfo(i) }, () => {})
    const off = events.vault(e => { if (same(e.project, project)) void refresh() })
    return () => { live = false; seq.current++; void off.then(f => f()) }
  }, [project, refresh])
  return { notes, info, error, refresh, version }
}
