const ORDER = ['none', 'off', 'default', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
/** Least to most thinking, whatever order the AI lists them in. Unknown names keep their place at the end. */
export const sortEfforts = (l: string[]) => [...l].sort((a, b) => rank(a) - rank(b))
const rank = (e: string) => { const i = ORDER.indexOf(e.toLowerCase()); return i < 0 ? ORDER.length : i }
const HINT: Record<string, string> = { none: 'Answers right away', off: 'Answers right away', default: 'The AI decides', minimal: 'Barely stops to think', low: 'Quick, for simple things', medium: 'A good balance for most things', high: 'Takes its time on hard things', xhigh: 'For the hardest problems, slower', max: 'Everything it has, slowest' }
export const effortHint = (e: string) => HINT[e.toLowerCase()] ?? ''
/** 0..1 along the slider to the nearest stop. */
export const nearest = (p: number, n: number) => (n < 2 ? 0 : Math.round(Math.max(0, Math.min(1, p)) * (n - 1)))
/** While dragging the thumb leans toward the stops, so they can be felt. */
export function lean(p: number, n: number) {
  const c = Math.max(0, Math.min(1, p))
  if (n < 2) return 0
  const step = 1 / (n - 1), stop = nearest(c, n) * step, off = (c - stop) / (step / 2)
  return stop + Math.sign(off) * off * off * (step / 2)
}
