// Reviewing what changed, without any screen parts: per file, the accepted version (baseline) against what is in the editor now.
import { createStore } from 'zustand'
import type { DiffResult, DiffSide, Hunk } from '../lib/ipc'
import type { GitFile } from '../lib/types'

/** What was accepted: a new baseline, or for files without text to compare, the state that was seen. */
export type Kept = { text: string } | { mark: string }
export interface Deps {
  changes(): Promise<GitFile[]>
  /** The version from before the AI started, and what is on disk now. */
  diff(rel: string): Promise<{ oldText: string; newText: string; binary: boolean; mtime: number }>
  pathOf(f: { rel: string; path?: string }): string
  /** Unsaved text of an open file, or null when the disk has it all. */
  unsaved(path: string): string | null
  /** Files with unsaved text, relative to the project. */
  dirty(): string[]
  edit(path: string, text: string): void
  write(path: string, text: string, mtime?: number): Promise<unknown>
  restore(rels: string[]): Promise<unknown>
  compute(oldText: string, newText: string): Promise<DiffResult>
  apply(text: string, h: Hunk, side: DiffSide): Promise<string>
  kept: { get(rel: string): Kept | undefined; set(rel: string, k: Kept | null): void; rels(): string[] }
}
/** `left` = changes still to decide; null while the file is being read. `extra` = the same on disk as before the AI, but edited in the editor or accepted earlier. */
export interface Row { rel: string; path: string; status: GitFile['status']; added: number; removed: number; left: number | null; error?: string; opaque?: boolean; extra?: boolean }
export interface Open { rel: string; base: string; cur: string; mtime: number; hunks: Hunk[]; binary: boolean }
export interface Review { rows: Row[] | null; error: string; sel: string | null; open: Open | null; busy: boolean }

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const print = (r: Row, mtime: number) => `${r.status}:${mtime}`
export const CHANGED = 'This file changed in the meantime. Here is the new version, nothing was changed.'
export const leftOf = (rows: Row[] | null) => (rows ?? []).reduce((n, r) => n + (r.left ?? 0), 0)

export function createReview(d: Deps) {
  const store = createStore<Review>(() => ({ rows: null, error: '', sel: null, open: null, busy: false })), { getState: get, setState: set } = store
  let over = false, listing = 0
  const turn = new Map<string, number>()          // newest reading of a file wins
  const rowOf = (rel: string) => get().rows?.find(r => r.rel === rel)
  const put = (rel: string, p: Partial<Row>) => set(s => ({ rows: s.rows && s.rows.map(r => (r.rel === rel ? { ...r, error: undefined, ...p } : r)) }))
  const whole = (r: Row) => r.status === 'added' || r.status === 'untracked' || r.status === 'deleted'

  async function read(r: Row) {
    const f = await d.diff(r.rel), k = d.kept.get(r.rel), open = f.binary ? null : d.unsaved(r.path), mine = open !== null && f.newText.startsWith('\ufeff') && !open.startsWith('\ufeff') ? '\ufeff' + open : open, cur = mine ?? f.newText
    const base = k && 'text' in k ? k.text : f.oldText, opaque = f.binary || (r.status !== 'modified' && base === cur && mine === null && !(k && 'text' in k))
    return { base, cur, mtime: f.mtime, binary: f.binary, unsaved: mine !== null, opaque, seen: !!k && 'mark' in k && k.mark === print(r, f.mtime) }
  }
  /** Reads one file again and counts its changes. A file that cannot be read says so in its own row. */
  async function refresh(rel: string): Promise<void> {
    const r = rowOf(rel); if (!r || over) return
    const n = (turn.get(rel) ?? 0) + 1; turn.set(rel, n)
    try {
      const f = await read(r), was = get().open, same = was?.rel === rel && was.base === f.base && was.cur === f.cur && was.binary === f.binary
      const hunks = f.opaque ? [] : same ? was.hunks : (await d.compute(f.base, f.cur)).hunks
      if (over || turn.get(rel) !== n) return
      put(rel, { left: f.opaque ? (f.seen ? 0 : 1) : hunks.length, opaque: f.opaque })
      if (get().sel === rel) { if (!same) set({ open: { rel, base: f.base, cur: f.cur, mtime: f.mtime, hunks, binary: f.binary } }); else if (was.mtime !== f.mtime) set({ open: { ...was, mtime: f.mtime } }) }
    } catch (e) {
      if (over || turn.get(rel) !== n) return
      put(rel, { left: 0, error: why(e) }); if (get().sel === rel) set({ open: null })
    }
  }
  /** `only` = the files something happened to; the others keep their counts. */
  async function list(only?: (path: string) => boolean): Promise<void> {
    const n = ++listing
    try {
      const l = await d.changes(); if (over || n !== listing) return
      const had = new Map((get().rows ?? []).map(r => [r.rel, r])), here = new Set(l.map(f => f.rel)), more = [...new Set([...d.dirty(), ...d.kept.rels()])].filter(rel => !here.has(rel))
      const rows: Row[] = [...l.map(f => ({ rel: f.rel, path: d.pathOf(f), status: f.status, added: f.added, removed: f.removed })), ...more.map(rel => ({ rel, path: d.pathOf({ rel }), status: 'modified' as const, added: 0, removed: 0, extra: true }))]
        .map(r => { const o = had.get(r.rel); return { ...r, left: o?.left ?? null, error: o?.error, opaque: o?.opaque } })
      const { sel } = get(), next = rows.some(r => r.rel === sel) ? sel : rows[0]?.rel ?? null
      set(s => ({ rows, error: '', sel: next, open: s.open?.rel === next ? s.open : null }))
      const order = [...rows].sort((a, b) => Number(b.rel === next) - Number(a.rel === next))
      for (const r of order) { if (over || n !== listing) return; const o = had.get(r.rel); if (!only || !o || o.left === null || o.status !== r.status || only(r.path)) await refresh(r.rel) }
    } catch (e) { if (!over && n === listing) set({ error: why(e), rows: null }) }
  }
  const select = (rel: string) => { if (get().sel === rel) return; set({ sel: rel, open: null }); void refresh(rel) }
  const during = async <T>(fn: () => Promise<T>): Promise<T | undefined> => { if (get().busy) return undefined; set({ busy: true }); try { return await fn() } finally { set({ busy: false }) } }

  /** The baseline takes this change over. */
  const accept = (h: Hunk) => during(async () => {
    const o = get().open; if (!o) return
    d.kept.set(o.rel, { text: await d.apply(o.base, h, 'accept') }); await refresh(o.rel)
  })
  const acceptFile = async (r: Row) => {
    const f = await read(r); d.kept.set(r.rel, f.opaque ? { mark: print(r, f.mtime) } : { text: f.cur }); await refresh(r.rel)
  }
  const acceptFiles = (rels: string[]) => during(async () => {
    for (const rel of rels) { const r = rowOf(rel); if (!r || r.left === 0) continue; try { await acceptFile(r) } catch (e) { put(rel, { left: 0, error: why(e) }) } }
  })
  /** The file gets the baseline's lines back; everything else in it stays as it is, byte for byte. */
  const revert = (h: Hunk) => during(async () => {
    const o = get().open, r = o && rowOf(o.rel); if (!o || !r) return
    if (whole(r) && !d.kept.get(r.rel)) { await d.restore([r.rel]); return list(p => p === r.path) }
    const f = await read(r); if (f.cur !== o.cur || f.base !== o.base) { await refresh(r.rel); throw new Error(CHANGED) }
    const text = await d.apply(f.cur, h, 'revert')
    if (f.unsaved) d.edit(r.path, text)
    else { try { await d.write(r.path, text, f.mtime) } catch (e) { await refresh(r.rel); throw get().open?.cur === o.cur ? e : new Error(CHANGED) } }
    await refresh(r.rel)
  })
  /** Whole files back to their baseline. What was accepted before stays; a safety copy is made first. */
  const revertFiles = (rels: string[]) => during(async () => {
    const l = rels.map(rowOf).filter((r): r is Row => !!r && !r.error), back: { r: Row; text: string }[] = []
    for (const r of l) {
      const f = await read(r), k = d.kept.get(r.rel)
      if (f.unsaved) d.edit(r.path, f.base)
      if (k && 'text' in k) back.push({ r, text: k.text })
    }
    const disk = l.filter(r => !r.extra || d.kept.get(r.rel)).map(r => r.rel); if (disk.length) await d.restore(disk)
    for (const { r, text } of back) await d.write(r.path, text)
    for (const r of l) { const k = d.kept.get(r.rel); if (k && !('text' in k)) d.kept.set(r.rel, null) }
    await list()
  })
  return { store, list, refresh, select, accept, acceptFiles, revert, revertFiles, stop: () => { over = true } }
}
export type Reviewing = ReturnType<typeof createReview>
