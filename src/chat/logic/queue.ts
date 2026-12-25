import type { QueuedMessage } from '../../lib/ipc'
const MAX = 80
/** One line of at most 80 characters; the names of the files when there are no words. */
export function queuePreview(m: Pick<QueuedMessage, 'text' | 'attachments'>): string {
  const t = [...(m.text.trim() ? m.text.trim().replace(/\s+/g, ' ') : m.attachments.map(a => a.name).join(', '))]
  return t.length > MAX ? `${t.slice(0, MAX - 1).join('')}…` : t.join('')
}
