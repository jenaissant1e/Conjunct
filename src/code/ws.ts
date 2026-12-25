// Workspace state shared by the panels: which folder is shown, git status, file flags, terminal-detected addresses.
import { useEffect } from 'react'
import { create } from 'zustand'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type * as T from '../lib/types'
import * as L from './lib'

export interface FileFlag {
  state: 'loading' | 'ready' | 'binary' | 'error'
  dirty?: boolean; readOnly?: boolean; error?: string
  /** 'changed': edited elsewhere while we hold unsaved edits. 'gone': no longer on disk. */
  disk?: 'changed' | 'gone'
}
interface Ws {
  git: T.GitStatus | null; gitError: string | null; gitTick: number
  flags: Record<string, FileFlag>
  cursor: { line: number; col: number; selected: number } | null; language: string
  urls: string[]; previewUrl: string | null
  mainFolder: boolean                    // look at the project folder although the session has its own copy
}
export const useWs = create<Ws>(() => ({ git: null, gitError: null, gitTick: 0, flags: {}, cursor: null, language: '', urls: [], previewUrl: null, mainFolder: false }))
export const setFlag = (path: string, p: Partial<FileFlag> | null) => useWs.setState(s => {
  const k = L.norm(path), flags = { ...s.flags }
  if (!p) { if (!(k in flags)) return s; delete flags[k]; return { flags } }
  const old = flags[k], next = { ...(old ?? { state: 'loading' as const }), ...p }
  if (old && (Object.keys(next) as (keyof FileFlag)[]).every(x => old[x] === next[x])) return s
  flags[k] = next; return { flags }
})

/** The session's own copy of the project, when it has one. */
const copyOf = (s: ReturnType<typeof useStore.getState>) => (s.session?.space === 'code' && s.session.worktree && s.project && L.norm(s.session.project ?? '') === L.norm(s.project.path) ? s.session.worktree : null)
const rootOf = (s: ReturnType<typeof useStore.getState>, main: boolean) => (!s.project ? null : L.win(main ? s.project.path : copyOf(s)?.path ?? s.project.path))
export const getRoot = () => rootOf(useStore.getState(), useWs.getState().mainFolder)
export function useRoot() { const main = useWs(s => s.mainFolder); return useStore(s => rootOf(s, main)) }
export const useCopy = () => useStore(copyOf)

const toast = (t: string, k?: 'info' | 'ok' | 'error') => useStore.getState().toast(t, k)
export const guard = <R,>(fn: () => Promise<R>) => useStore.getState().guard(fn)

/* ---------- git ---------- */
let gitBusy = false, gitAgain = false, gitTimer: ReturnType<typeof setTimeout> | undefined
export async function refreshGit(): Promise<void> {
  if (gitBusy) { gitAgain = true; return }
  const root = getRoot(); if (!root) return useWs.setState({ git: null, gitError: null })
  gitBusy = true
  try { const git = await api.gitStatus(root); if (root === getRoot()) useWs.setState(s => ({ git, gitError: null, gitTick: s.gitTick + 1 })) }
  catch (e) { if (root === getRoot()) useWs.setState({ gitError: e instanceof Error ? e.message : String(e) }) }
  finally { gitBusy = false; if (gitAgain) { gitAgain = false; void refreshGit() } }
}
export const refreshGitSoon = (ms = 250) => { clearTimeout(gitTimer); gitTimer = setTimeout(() => void refreshGit(), ms) }
/** Runs a git action, shows its error, then refreshes whatever happened. */
export async function gitDo(fn: (root: string) => Promise<unknown>, done?: string): Promise<boolean> {
  const root = getRoot(); if (!root) return false
  const ok = await guard(async () => { await fn(root); return true })
  if (ok && done) toast(done, 'ok')
  await refreshGit()
  return !!ok
}

/* ---------- live refresh: one set of listeners for the whole app run ---------- */
type FsCb = (paths: string[]) => void
const fsSubs = new Set<FsCb>()
/** Called with changed paths; an empty list means "look again at everything". */
export const onFs = (cb: FsCb) => { fsSubs.add(cb); return () => { fsSubs.delete(cb) } }
const emitFs = (paths: string[]) => { fsSubs.forEach(f => f(paths)); refreshGitSoon() }
let watching = false
export function watch() {
  if (watching) return
  watching = true
  void events.fs(e => { if (e.paths.length) emitFs(e.paths) })
  // A session's own copy may sit outside the watched folder, so look again whenever an AI finishes.
  void events.turn(e => { if (e.type === 'end') emitFs([]) })
  let last = 0
  addEventListener('focus', () => { if (Date.now() - last > 3000) { last = Date.now(); refreshGitSoon(50) } })
}

/* ---------- terminals: only the list, so showing it does not load the terminal itself ---------- */
export interface Term { key: number; name: string; cwd: string; exited: number | null }
export const useTerms = create<{ list: Term[]; active: number | null }>(() => ({ list: [], active: null }))

/* ---------- remembered sizes ---------- */
export const saved = <V,>(key: string, fallback: V): V => { try { const v = localStorage.getItem('vc.code.' + key); return v === null ? fallback : (JSON.parse(v) as V) } catch { return fallback } }
export const save = (key: string, v: unknown) => { try { localStorage.setItem('vc.code.' + key, JSON.stringify(v)); return true } catch { return false } }

/* ---------- helpers used by several panels ---------- */
export const ask = (text: string) => { useStore.getState().draft(text); window.dispatchEvent(new Event('vc-code-talk')) }
export async function reveal(path: string) { await guard(() => api.revealPath(L.win(path))) }
export function openTab(id: string) { useStore.getState().openFile(id) }

export function useInterval(fn: () => void, ms: number | null) {
  useEffect(() => { if (ms === null) return; const t = setInterval(fn, ms); return () => clearInterval(t) }, [ms])
}
