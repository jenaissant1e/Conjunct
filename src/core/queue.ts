// Queued messages in TypeScript, used while the Rust core is switched off. Same rules as core/vision-core/src/queue.rs.
import type { QueuedMessage, QueueStatus } from '../lib/ipc'

export type QueueOp =
  | { op: 'push'; item: QueuedMessage }
  | { op: 'edit'; id: string; text: string }
  | { op: 'remove' | 'promote'; id: string }
  | { op: 'reorder'; conversation_id: string; ids: string[] }
  | { op: 'status'; id: string; status: QueueStatus; error?: string }
  | { op: 'flush' | 'settle' | 'clear'; conversation_id: string }
const VERSION = 1

export const of = (l: QueuedMessage[], conversation: string) => l.filter(m => m.conversation_id === conversation)
const queued = ({ error: _, ...m }: QueuedMessage): QueuedMessage => ({ ...m, status: 'queued' })
/** The conversation's messages in their new order, in the places that conversation had. */
function arrange(l: QueuedMessage[], conversation: string, next: QueuedMessage[]): QueuedMessage[] {
  let i = 0; return l.map(m => (m.conversation_id === conversation ? next[i++] : m))
}

export function apply(l: QueuedMessage[], op: QueueOp): QueuedMessage[] {
  const find = (id: string) => { const m = l.find(x => x.id === id); if (!m) throw new Error('That message is no longer in the queue.'); return m }
  const waiting = (id: string) => { const m = find(id); if (m.status === 'sending') throw new Error('That message is already being sent.'); return m }
  const change = (id: string, fn: (m: QueuedMessage) => QueuedMessage) => l.map(m => (m.id === id ? fn(m) : m))
  switch (op.op) {
    case 'push': if (!op.item.text.trim() && !op.item.attachments.length) throw new Error('Write a message first.'); return [...l, op.item]
    case 'edit': {
      const m = waiting(op.id), text = op.text.trim(); if (!text && !m.attachments.length) throw new Error('Write a message first.')
      return change(op.id, x => ({ ...queued(x), text }))
    }
    case 'remove': waiting(op.id); return l.filter(m => m.id !== op.id)
    case 'promote': { const m = waiting(op.id); return arrange(l, m.conversation_id, [queued(m), ...of(l, m.conversation_id).filter(x => x.id !== m.id)]) }
    case 'reorder': {
      const mine = of(l, op.conversation_id), first = [...new Set(op.ids)].flatMap(id => mine.filter(m => m.id === id))
      return arrange(l, op.conversation_id, [...first, ...mine.filter(m => !op.ids.includes(m.id))])
    }
    case 'status': find(op.id); return change(op.id, m => ({ ...queued(m), status: op.status, ...(op.error ? { error: op.error } : {}) }))
    case 'flush': return l.map(m => (m.conversation_id === op.conversation_id && m.status === 'failed' ? queued(m) : m))
    case 'settle': return l.filter(m => m.conversation_id !== op.conversation_id || m.status !== 'sent')
    case 'clear': return l.filter(m => m.conversation_id !== op.conversation_id || m.status === 'sending' || m.status === 'sent')
  }
}
export const format = (items: QueuedMessage[]) => JSON.stringify({ schema_version: VERSION, items }, null, 2)

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const STATUS = ['queued', 'sending', 'sent', 'failed']
const isMessage = (v: unknown): v is QueuedMessage => isObject(v) && [v.id, v.conversation_id, v.text, v.created_at].every(x => typeof x === 'string') && Array.isArray(v.attachments) && typeof v.status === 'string' && STATUS.includes(v.status)
/** After a restart everything that was not sent waits again. Throws when the file is damaged. */
export function parse(text: string): QueuedMessage[] {
  const v: unknown = JSON.parse(text)
  if (!isObject(v) || !Array.isArray(v.items) || !v.items.every(isMessage)) throw new Error('The queue file is damaged.')
  return v.items.filter(m => m.status !== 'sent').map(queued)
}
