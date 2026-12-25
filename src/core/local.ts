// Every command of the shared schema in TypeScript: the way back while the Rust core is switched off, and what the
// browser preview runs on. Same commands, same results, same events; only the files come from outside.
import type { Commands, Events, Preset } from '../lib/ipc'
import { applyHunk, computeDiff } from './diff'
import * as presets from './presets'
import * as queue from './queue'

export interface Files {
  read(name: 'queues' | 'presets'): Promise<string | null>
  write(name: 'queues' | 'presets', text: string): Promise<void>
  /** Keeps a copy of a damaged file. */
  backup(name: 'queues' | 'presets'): Promise<void>
  readJson(path: string): Promise<string>
  writeJson(path: string, text: string): Promise<void>
}
export type Core = { [K in keyof Commands]: (args: Commands[K]['args']) => Promise<Commands[K]['result']> }
export type Tell = <K extends keyof Events>(event: K, payload: Events[K]) => void

export function localCore(files: Files, tell: Tell): Core {
  const make: presets.Make = { id: () => crypto.randomUUID().replaceAll('-', ''), now: () => new Date().toISOString() }
  let last: Promise<unknown> = Promise.resolve()
  /** One after the other, so two quick changes can't undo each other. */
  const inTurn = <R>(fn: () => Promise<R>): Promise<R> => { const p = last.then(fn, fn); last = p.catch(() => undefined); return p }

  const loadQueue = async () => {
    const text = await files.read('queues'); if (text === null) return []
    try { return queue.parse(text) } catch { await files.backup('queues'); await files.write('queues', queue.format([])); return [] }
  }
  // Read once: what is being sent right now would come back from the file as waiting.
  let items: ReturnType<typeof queue.parse> | null = null
  const change = (op: queue.QueueOp, conversation: (l: ReturnType<typeof queue.parse>) => string | undefined) => inTurn(async () => {
    const before = items ?? (await loadQueue()), id = conversation(before), next = queue.apply(before, op)
    await files.write('queues', queue.format(next)); items = next
    const mine = id === undefined ? [] : queue.of(next, id)
    if (id !== undefined) tell('vc:queue', { conversation_id: id, items: mine })
    return mine
  })
  const byId = (op: Extract<queue.QueueOp, { id: string }>) => change(op, l => l.find(m => m.id === op.id)?.conversation_id)
  const byChat = (op: Extract<queue.QueueOp, { conversation_id: string }>) => change(op, () => op.conversation_id)

  const save = (own: Preset[]) => files.write('presets', presets.format(own))
  const load = async () => {
    const r = presets.parse(await files.read('presets'), make)
    if (r.damaged) { await files.backup('presets'); await save(r.own) }
    return r.own
  }
  const all = (own: Preset[]) => [...presets.BUILTIN, ...own]
  const edit = (op: Parameters<typeof presets.apply>[1]) => inTurn(async () => { const own = presets.apply(await load(), op, make); await save(own); tell('vc:presets', all(own)); return all(own) })

  return {
    queue_list: ({ conversationId }) => inTurn(async () => { items ??= await loadQueue(); return queue.of(items, conversationId) }),
    queue_push: ({ conversationId, text, attachments }) => byItem({ id: make.id(), conversation_id: conversationId, text, attachments, created_at: make.now(), status: 'queued' }),
    queue_edit: ({ id, text }) => byId({ op: 'edit', id, text }),
    queue_remove: ({ id }) => byId({ op: 'remove', id }),
    queue_promote: ({ id }) => byId({ op: 'promote', id }),
    queue_status: ({ id, status, error }) => byId({ op: 'status', id, status, error }),
    queue_reorder: ({ conversationId, ids }) => byChat({ op: 'reorder', conversation_id: conversationId, ids }),
    queue_flush: ({ conversationId }) => byChat({ op: 'flush', conversation_id: conversationId }),
    queue_settle: ({ conversationId }) => byChat({ op: 'settle', conversation_id: conversationId }),
    queue_clear: ({ conversationId }) => byChat({ op: 'clear', conversation_id: conversationId }),
    preset_list: () => inTurn(async () => all(await load())),
    preset_save: ({ draft }) => edit({ op: 'save', draft }),
    preset_duplicate: ({ id }) => edit({ op: 'duplicate', id }),
    preset_delete: ({ id }) => edit({ op: 'delete', id }),
    preset_import: ({ path }) => inTurn(async () => {
      const text = await files.readJson(path), r = presets.importText(await load(), text.replace(/^\uFEFF/, ''), make)
      await save(r.own); tell('vc:presets', all(r.own))
      return { added: r.added, skipped: r.skipped, errors: r.errors, presets: all(r.own) }
    }),
    preset_export: ({ path }) => inTurn(async () => files.writeJson(path, presets.format(all(await load())))),
    diff_compute: async ({ oldText, newText }) => computeDiff(oldText, newText),
    diff_apply: async ({ text, hunk, side }) => applyHunk(text, hunk, side),
  }
  function byItem(item: Extract<queue.QueueOp, { op: 'push' }>['item']) { return change({ op: 'push', item }, () => item.conversation_id) }
}
