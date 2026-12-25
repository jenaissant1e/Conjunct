import type { Model, ProviderId } from '../../lib/types'
import { score } from './triggers'
export const SOURCE: Record<ProviderId, string> = { opencode: 'OpenCode', antigravity: 'Antigravity', claude: 'Claude Code', codex: 'Codex' }
export interface ModelGroup { id: string; label: string; models: Model[] }
/** Favourites first, then one group per company. With a query, groups are ordered by their best match. */
export function groupModels(models: Model[], favorites: string[], query: string): ModelGroup[] {
  const q = query.trim()
  const words = q.split(/\s+/).filter(Boolean)
  const val = (m: Model) => {
    let sum = 0
    for (const w of words) {
      const hay = [m.name, m.via ?? '', m.company, m.via ? '' : SOURCE[m.provider], m.free ? 'free' : '', m.vision ? 'images vision' : '', m.id]
      const best = Math.max(...hay.map(h => (h.toLowerCase().includes(w.toLowerCase()) ? score(w, h) : -1)))
      if (best < 0) return -1
      sum += best
    }
    return sum
  }
  const hits = models.map(m => ({ m, s: words.length ? val(m) : 0 })).filter(x => x.s >= 0)
  if (words.length) hits.sort((a, b) => b.s - a.s)
  const groups: ModelGroup[] = []
  const fav = hits.filter(x => favorites.includes(x.m.key)).map(x => x.m)
  if (fav.length) groups.push({ id: 'favorites', label: 'Favourites', models: fav })
  for (const { m } of hits) {
    if (favorites.includes(m.key)) continue
    // The user's own APIs are found by the name they gave them.
    const label = m.via ?? m.company, id = m.via ? `via:${m.via}` : m.company, g = groups.find(x => x.id === id)
    if (g) g.models.push(m); else groups.push({ id, label, models: [m] })
  }
  if (!words.length) {
    const rest = groups.filter(g => g.id !== 'favorites').sort((a, b) => a.label.localeCompare(b.label))
    return [...groups.filter(g => g.id === 'favorites'), ...rest]
  }
  return groups
}
const EFFORT: Record<string, string> = { none: 'Off', off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum', default: 'Default' }
export const effortLabel = (e: string) => EFFORT[e.toLowerCase()] ?? e.charAt(0).toUpperCase() + e.slice(1)
