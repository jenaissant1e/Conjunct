// Pages an AI made open in Eye, beside the chat. The AI names one in a small block; the core turns a file into an address.
import { EYE } from '../code/tabs'
import { act, useEye } from '../eye/store'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Message } from '../lib/types'
import { showTab } from '../panel/state'
import { isWork } from '../shell/state'
import { previewIn } from './logic/preview'

/** Any web address in Eye: beside a chat, or on its own screen from elsewhere. */
export function showInEye(url: string) {
  const have = useEye.getState().tabs.find(t => t.url === url && !t.private && t.id)
  useStore.setState({ browserUrl: url })
  if (isWork(useStore.getState().view)) showTab(EYE); else useStore.getState().setView('browser')
  if (have) act(have, 'reload')                     // the page was changed since
}
/** `asked`: the user clicked. By itself only a page on this PC opens. */
export async function showPage(session: string, target: string, asked = false) {
  const s = useStore.getState()
  if (!asked) { try { const r = await api.siteShow(session, target); if (r.local && useStore.getState().session?.id === session) showInEye(r.url) } catch { /* the button in the chat tells why */ } return }
  await s.guard(async () => showInEye((await api.siteShow(session, target)).url))
}
let on = false
export function watchPreviews() {
  if (on) return; on = true
  void events.preview(e => void showPage(e.sessionId, e.target))
}
export function previewAfter(session: string, m: Message) {
  if (m.role !== 'assistant' || m.status !== 'done') return
  const t = previewIn(m.parts.flatMap(p => (p.type === 'text' ? [p.text] : [])).join('\n\n')); if (t) void showPage(session, t)
}
