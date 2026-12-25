// Folder tree state. Lives outside React so expansion survives refreshes, panel switches and view changes.
import { create } from 'zustand'
import { api } from '../lib/api'
import type { FsEntry } from '../lib/types'
import * as L from './lib'
import { onFs, save, saved } from './ws'

interface TreeState { root: string | null; dirs: Map<string, FsEntry[]>; open: Set<string>; loading: Set<string>; errors: Map<string, string>; selected: string | null; revealTick: number }
export const useTree = create<TreeState>(() => ({ root: null, dirs: new Map(), open: new Set(), loading: new Set(), errors: new Map(), selected: null, revealTick: 0 }))
const get = useTree.getState, set = useTree.setState
const keep = () => { const { root, open } = get(); if (root) save('open:' + L.norm(root), [...open].slice(0, 400)) }
const same = (a: FsEntry[] | undefined, b: FsEntry[]) => !!a && a.length === b.length && a.every((x, i) => x.path === b[i].path && x.dir === b[i].dir && x.ignored === b[i].ignored)

const seq = new Map<string, number>(), real = new Map<string, string>()   // norm(path) -> the name as Windows spells it
export async function loadDir(p: string): Promise<void> {
  const path = real.get(L.norm(p)) ?? L.win(p), k = L.norm(path), root = get().root, n = (seq.get(k) ?? 0) + 1
  seq.set(k, n)
  if (!get().dirs.has(k)) set(s => ({ loading: new Set(s.loading).add(k) }))
  let list: FsEntry[] | null = null, error = ''
  try { list = L.sortEntries(await api.fsList(path)); for (const e of list) if (e.dir) real.set(L.norm(e.path), e.path) } catch (e) { error = e instanceof Error ? e.message : String(e) }
  if (get().root !== root || seq.get(k) !== n) return           // project changed, or a newer read is on its way
  set(s => {
    const loading = new Set(s.loading); loading.delete(k)
    const errors = new Map(s.errors)
    if (list) { errors.delete(k); if (same(s.dirs.get(k), list)) return { loading, errors }; const dirs = new Map(s.dirs); dirs.set(k, list); return { dirs, loading, errors } }
    // The folder vanished or cannot be read: forget it, and remember why when the user opened it.
    const dirs = new Map(s.dirs); dirs.delete(k)
    const open = new Set(s.open); if (root && k !== L.norm(root)) open.delete(k)
    if (root && k === L.norm(root)) errors.set(k, error)
    return { dirs, loading, errors, open }
  })
}
export async function setRoot(root: string | null) {
  if (get().root === root) return
  seq.clear(); real.clear(); if (root) real.set(L.norm(root), root)
  const open = new Set(root ? saved<string[]>('open:' + L.norm(root), []) : [])
  set({ root, dirs: new Map(), open, loading: new Set(), errors: new Map(), selected: null })
  if (!root) return
  await loadDir(root)
  // Parents first, so every folder is read under its real name; folders that are gone are forgotten.
  for (const k of [...open].sort((a, b) => a.length - b.length)) {
    if (get().root !== root) return
    if (real.has(k)) await loadDir(k); else set(s => { const o = new Set(s.open); o.delete(k); return { open: o } })
  }
}
export function toggle(path: string, want?: boolean) {
  const k = L.norm(path), open = new Set(get().open), on = want ?? !open.has(k)
  if (on) { open.add(k); if (!get().dirs.has(k)) void loadDir(path) } else open.delete(k)
  set({ open }); keep()
}
export const collapseAll = () => { set({ open: new Set() }); keep() }
export const select = (path: string | null) => set({ selected: path ? L.norm(path) : null })
/** Opens every folder above `path` and selects it. */
export async function revealInTree(path: string) {
  const { root } = get(); if (!root || !L.inside(root, path)) return
  const up = L.ancestors(root, path).slice(1)
  if (up.length) {
    const open = new Set(get().open); up.forEach(p => open.add(L.norm(p))); set({ open }); keep()
    for (const p of up) if (!get().dirs.has(L.norm(p))) await loadDir(p)
  }
  if (get().root === root) set(s => ({ selected: L.norm(path), revealTick: s.revealTick + 1 }))
}
export const refreshTree = () => Promise.all([...get().dirs.keys()].map(d => loadDir(d)))
onFs(paths => { const { dirs, root } = get(); if (root) for (const d of paths.length ? L.dirsToReload(paths, dirs.keys()) : dirs.keys()) void loadDir(d) })
