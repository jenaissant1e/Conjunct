import type { Preset } from '../lib/ipc'
export const NO_TAG = 'No tag'
/** Every word must appear in the title, the text or a tag. */
export function search(l: Preset[], query: string): Preset[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return l
  return l.filter(p => { const hay = `${p.title}\n${p.body}\n${p.tags.join('\n')}`.toLowerCase(); return words.every(w => hay.includes(w)) })
}
/** One group per tag, by name; a preset is in the group of each of its tags. Those without one come last. */
export function byTag(l: Preset[]): [string, Preset[]][] {
  const g = new Map<string, { name: string; l: Preset[] }>()
  for (const p of l) for (const t of p.tags) { const k = t.toLowerCase(), had = g.get(k); if (had) had.l.push(p); else g.set(k, { name: t, l: [p] }) }
  const none = l.filter(p => !p.tags.length), sort = (x: Preset[]) => [...x].sort((a, b) => a.title.localeCompare(b.title))
  return [...[...g.values()].sort((a, b) => a.name.localeCompare(b.name)).map((x): [string, Preset[]] => [x.name, sort(x.l)]), ...(none.length ? [[NO_TAG, sort(none)] as [string, Preset[]]] : [])]
}
export const readTags = (s: string) => s.split(',').map(t => t.trim()).filter(Boolean)
