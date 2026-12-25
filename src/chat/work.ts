// How much of an AI's work a chat shows: everything as it happens, or one line that opens on a click.
import { create } from 'zustand'

export type Work = 'full' | 'short'
const KEY = 'chat.work'
const saved = (): Work => { try { return localStorage.getItem(KEY) === 'short' ? 'short' : 'full' } catch { return 'full' } }
export const useWork = create<{ show: Work }>(() => ({ show: saved() }))
export const setWork = (show: Work) => { useWork.setState({ show }); try { localStorage.setItem(KEY, show) } catch { /* only for this run then */ } }

/** Small things that can be shown or hidden; kept on this PC. */
const LOOK = 'ui.look'
interface Look { statusBar: boolean; tools: boolean; /** Null follows the calendar. */ christmas: boolean | null }
const look = (): Look => { try { const j = JSON.parse(localStorage.getItem(LOOK) ?? '{}'); return { statusBar: j.statusBar === true, tools: j.tools === true, christmas: typeof j.christmas === 'boolean' ? j.christmas : null } } catch { return { statusBar: false, tools: false, christmas: null } } }
export const useLook = create<Look>(look)
export const setLook = (p: Partial<Look>) => { useLook.setState(p); try { localStorage.setItem(LOOK, JSON.stringify(useLook.getState())) } catch { /* only for this run then */ } }

/** December until Epiphany, unless the user chose otherwise. */
export const inSeason = (d = new Date()) => d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6)
export const useChristmas = () => useLook(s => s.christmas ?? inSeason())

/** The end of a long output, the way a terminal leaves it on screen. */
export function tail(text: string, lines = 14, chars = 4_000): { text: string; hidden: number } {
  const all = text.replace(/\s+$/, '').split('\n'), last = all.slice(-lines).join('\n')
  return { text: last.length > chars ? '…' + last.slice(-chars) : last, hidden: Math.max(0, all.length - lines) }
}
