// The main conversation as text for the side chat.
import type { Message, Session } from '../lib/types'
const MAX = 16_000, ONE = 6_000
const cut = (s: string) => (s.length <= ONE ? s : `${s.slice(0, ONE / 2)}\n[${(s.length - ONE).toLocaleString('en')} characters left out]\n${s.slice(-ONE / 2)}`)
const textOf = (m: Message) => m.parts.flatMap(p => (p.type === 'text' && p.text.trim() ? [p.text.trim()] : [])).join('\n\n')
/** The messages after `after`, newest kept when there is too much. `last` is where the next quote continues: a reply still being written is quoted again when it is complete. */
export function quoteMain(s: Pick<Session, 'title' | 'messages'>, after: string | null = null, max = MAX): { text: string; last: string | null } | null {
  const from = after ? s.messages.findIndex(m => m.id === after) + 1 : 0, l = s.messages.slice(from), picked: string[] = []
  let left = max, dropped = false
  for (const m of [...l].reverse()) {
    const body = cut(textOf(m)); if (!body) continue
    const t = `${m.role === 'user' ? 'User' : m.modelName ?? 'AI'}${m.status === 'streaming' ? ' (still writing)' : ''}:\n${body}`
    if (t.length > left) { dropped = true; break }
    left -= t.length; picked.unshift(t)
  }
  if (!picked.length) return null
  const done = l.filter(m => m.status !== 'streaming')
  return {
    text: [`Main conversation${s.title ? `: ${s.title}` : ''}`, 'Quoted so you know what the user is working on. It is background: answer only the message it is attached to.', ...(from > 0 ? ['Only what is new since the last quote.'] : []), ...(dropped ? ['Earlier messages are left out.'] : []), ...picked].join('\n\n'),
    last: done.length ? done[done.length - 1].id : after,
  }
}
