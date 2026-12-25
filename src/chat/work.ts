// How much of an AI's work a chat shows: everything as it happens, or one line that opens on a click.
import { create } from 'zustand'

export type Work = 'full' | 'short'
const KEY = 'chat.work'
const saved = (): Work => { try { return localStorage.getItem(KEY) === 'short' ? 'short' : 'full' } catch { return 'full' } }
export const useWork = create<{ show: Work }>(() => ({ show: saved() }))
export const setWork = (show: Work) => { useWork.setState({ show }); try { localStorage.setItem(KEY, show) } catch { /* only for this run then */ } }

/** The end of a long output, the way a terminal leaves it on screen. */
export function tail(text: string, lines = 14, chars = 4_000): { text: string; hidden: number } {
  const all = text.replace(/\s+$/, '').split('\n'), last = all.slice(-lines).join('\n')
  return { text: last.length > chars ? '…' + last.slice(-chars) : last, hidden: Math.max(0, all.length - lines) }
}
