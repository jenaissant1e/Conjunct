// How much of an AI's work a chat shows: everything as it happens, or one line that opens on a click.
import { create } from 'zustand'

export type Work = 'full' | 'short'
const KEY = 'chat.work'
const saved = (): Work => { try { return localStorage.getItem(KEY) === 'short' ? 'short' : 'full' } catch { return 'full' } }
export const useWork = create<{ show: Work }>(() => ({ show: saved() }))
export const setWork = (show: Work) => { useWork.setState({ show }); try { localStorage.setItem(KEY, show) } catch { /* only for this run then */ } }

/** Small things that can be shown or hidden; kept on this PC. */
const LOOK = 'ui.look'
interface Look { statusBar: boolean; tools: boolean; season: 'auto' | 'off' | 'christmas' | 'newyear'; /** Replies look like each AI's own app. */ own: boolean; /** Names a better AI for what is being typed. */ suggest: boolean }
const look = (): Look => { try { const j = JSON.parse(localStorage.getItem(LOOK) ?? '{}'); return { statusBar: j.statusBar === true, tools: j.tools === true, season: ['off', 'christmas', 'newyear'].includes(j.season) ? j.season : j.christmas === false && j.season === undefined ? 'off' : 'auto', own: j.own !== false, suggest: j.suggest !== false } } catch { return { statusBar: false, tools: false, season: 'auto', own: true, suggest: true } } }
export const useLook = create<Look>(look)
export const setLook = (p: Partial<Look>) => { useLook.setState(p); try { localStorage.setItem(LOOK, JSON.stringify(useLook.getState())) } catch { /* only for this run then */ } }

export type Season = 'christmas' | 'newyear' | null
/** Christmas from December 1, New Year from December 29 to January 5. */
export const seasonOn = (d = new Date()): Season => { const m = d.getMonth(), n = d.getDate(); return (m === 11 && n >= 29) || (m === 0 && n <= 5) ? 'newyear' : m === 11 ? 'christmas' : null }
export const useSeason = (): Season => useLook(s => (s.season === 'auto' ? seasonOn() : s.season === 'off' ? null : s.season))

/** The end of a long output, the way a terminal leaves it on screen. */
export function tail(text: string, lines = 14, chars = 4_000): { text: string; hidden: number } {
  const all = text.replace(/\s+$/, '').split('\n'), last = all.slice(-lines).join('\n')
  return { text: last.length > chars ? '…' + last.slice(-chars) : last, hidden: Math.max(0, all.length - lines) }
}
