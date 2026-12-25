// Presets in TypeScript, used while the Rust core is switched off. Same rules as core/vision-core/src/presets.rs.
import builtins from '../../core/vision-core/data/builtin_presets.json'
import type { Preset, PresetDraft, PresetError } from '../lib/ipc'

export type PresetOp = { op: 'save'; draft: PresetDraft } | { op: 'duplicate' | 'delete'; id: string } | { op: 'import'; text: string }
export interface Make { id(): string; now(): string }
export const BUILTIN: Preset[] = builtins
export const VERSION = 1
const BODY_MAX = 20_000, LOCKED = "Built-in presets can't be changed. Duplicate it and change the copy.", GONE = 'That preset no longer exists.'
const isBuiltin = (id: unknown) => BUILTIN.some(p => p.id === id)
const line = (s: string, max: number) => [...s.trim().split(/\s+/).join(' ')].slice(0, max).join('')
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function tidy(d: { title: string; body: string; tags: string[] }) {
  const title = line(d.title, 120), body = d.body.trim(), tags: string[] = []
  if (!title) throw new Error('Give the preset a title.')
  if (!body) throw new Error('Write what the AI should be told.')
  if ([...body].length > BODY_MAX) throw new Error('The preset is too long. Keep it under 20,000 characters.')
  for (const t of d.tags.map(t => line(t, 32))) if (t && tags.length < 12 && !tags.some(x => x.toLowerCase() === t.toLowerCase())) tags.push(t)
  return { title, body, tags }
}

/** Reads entries one by one: a bad one is reported and never stops the rest. */
function readEntries(list: unknown[], own: Preset[], make: Make): { own: Preset[]; added: number; skipped: number; errors: PresetError[] } {
  const out = [...own], errors: PresetError[] = []; let skipped = 0, at: string | null = null
  const now = () => (at ??= make.now())
  list.forEach((v, index) => {
    const title = isObject(v) && typeof v.title === 'string' ? v.title : '', bad = (message: string) => { errors.push({ index, title, message }) }
    if (!isObject(v)) return bad('This is not a preset.')
    if (v.builtin === true && isBuiltin(v.id)) { skipped++; return }
    // Files from before versions called the body "text".
    const body = v.body ?? v.text, tags = v.tags ?? []
    if (typeof v.title !== 'string') return bad('"title" must be text.')
    if (typeof body !== 'string') return bad('"body" must be text.')
    if (!Array.isArray(tags) || !tags.every((t): t is string => typeof t === 'string')) return bad('"tags" must be a list of words.')
    try {
      const t = tidy({ title: v.title, body, tags }), free = typeof v.id === 'string' && v.id !== '' && !isBuiltin(v.id) && !out.some(p => p.id === v.id)
      const id = free ? String(v.id) : make.id(), created_at = typeof v.created_at === 'string' ? v.created_at : now()
      out.push({ id, ...t, created_at, updated_at: typeof v.updated_at === 'string' ? v.updated_at : created_at, builtin: false })
    } catch (e) { bad(e instanceof Error ? e.message : String(e)) }
  })
  return { own: out, added: out.length - own.length, skipped, errors }
}
function entries(text: string): unknown[] {
  let v: unknown
  try { v = JSON.parse(text) } catch { throw new Error('That file is not a preset library.') }
  if (Array.isArray(v)) return v
  if (isObject(v) && typeof v.schema_version === 'number' && v.schema_version > VERSION) throw new Error('That file was made by a newer version of Conjunct.')
  if (!isObject(v) || !Array.isArray(v.presets)) throw new Error('That file is not a preset library.')
  return v.presets
}
export const importText = (own: Preset[], text: string, make: Make) => readEntries(entries(text), own, make)

/** The user's own presets from the library file. `damaged`: something in it could not be read, so keep a copy. */
export function parse(text: string | null, make: Make): { own: Preset[]; damaged: boolean } {
  if (text === null) return { own: [], damaged: false }
  try { const r = importText([], text, make); return { own: r.own, damaged: r.errors.length > 0 } }
  catch (e) { if (e instanceof Error && e.message.includes('newer version')) throw e; return { own: [], damaged: true } }
}
export const format = (presets: Preset[]) => JSON.stringify({ schema_version: VERSION, presets }, null, 2)

export function apply(own: Preset[], op: Exclude<PresetOp, { op: 'import' }>, make: Make): Preset[] {
  switch (op.op) {
    case 'save': {
      const { id, ...d } = op.draft; if (isBuiltin(id)) throw new Error(LOCKED)
      const t = tidy(d); if (id && !own.some(p => p.id === id)) throw new Error(GONE)
      const at = make.now()
      return id ? own.map(p => (p.id === id ? { ...p, ...t, updated_at: at } : p)) : [...own, { id: make.id(), ...t, created_at: at, updated_at: at, builtin: false }]
    }
    case 'duplicate': {
      const p = [...BUILTIN, ...own].find(x => x.id === op.id); if (!p) throw new Error(GONE)
      const at = make.now(); return [...own, { ...p, id: make.id(), title: `${line(p.title, 113)} (copy)`, tags: [...p.tags], created_at: at, updated_at: at, builtin: false }]
    }
    case 'delete':
      if (isBuiltin(op.id)) throw new Error(LOCKED)
      if (!own.some(p => p.id === op.id)) throw new Error(GONE)
      return own.filter(p => p.id !== op.id)
  }
}
