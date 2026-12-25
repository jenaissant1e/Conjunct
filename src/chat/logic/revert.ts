import type { Checkpoint, Message } from '../../lib/types'
/** The state of the files before a message: the first restore point made from there on. Turns that changed nothing have none,
 *  and copies made by an undo are always newer than the point they undid. */
export function pointAt(messages: Message[], checkpoints: Checkpoint[], messageId: string): Checkpoint | undefined {
  const i = messages.findIndex(m => m.id === messageId); if (i < 0) return undefined
  const from = new Set(messages.slice(i).map(m => m.id))
  return checkpoints.filter(c => from.has(c.messageId)).reduce<Checkpoint | undefined>((a, c) => (!a || c.createdAt < a.createdAt ? c : a), undefined)
}
