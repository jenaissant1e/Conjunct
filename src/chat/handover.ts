import { useStore } from '../lib/store'
import type { Message } from '../lib/types'
import { textOf } from './logic/parts'

const MOST = 24_000
/** A chat as text for another AI: the newest messages that fit, whole ones only, oldest first. */
export function transcript(messages: Message[], most = MOST): string {
  const out: string[] = []; let left = most, cut = false
  for (const m of [...messages].reverse()) {
    const t = textOf(m); if (!t) continue
    const line = `${m.role === 'user' ? 'Me' : m.modelName ?? 'AI'}:\n${t}`
    if (line.length > left) { cut = true; if (!out.length) out.push(`${line.slice(0, left)}\n[shortened]`); break }
    left -= line.length; out.push(line)
  }
  return `${cut ? '[Earlier messages are left out.]\n\n' : ''}${out.reverse().join('\n\n')}`
}
/** Opens a new code session with this chat in the message box, so the user sees it and sends it. */
export function continueInCode() {
  const st = useStore.getState(), said = st.session ? transcript(st.session.messages) : ''
  st.newSession('code')
  if (said) useStore.getState().draft(`Continue from this chat in the project:\n\n${said}\n\nNext: `)
}
