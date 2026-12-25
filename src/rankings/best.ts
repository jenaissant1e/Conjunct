import type { Model, Rankings } from '../lib/types'
import { lines, plain } from './logic'

export type Task = 'web' | 'coding' | 'reasoning'
export const TASK: Record<Task, string> = { web: 'building websites', coding: 'coding', reasoning: 'hard thinking' }
const WORDS: [Task, RegExp][] = [
  ['web', /\b(website|web ?site|landing ?page|web ?page|homepage|html|css|tailwind|react|vue|svelte|next\.?js|front-?end|navbar|hero section|responsive)\b/gi],
  ['coding', /\b(code|coding|bug|debug|function|class|api|script|python|javascript|typescript|rust|java|c\+\+|c#|sql|regex|compile|refactor|unit tests?|stack ?trace|exception|terminal|git|docker|algorithm|program)\b/gi],
  ['reasoning', /\b(prove|proof|solve|equation|calculate|maths?|integral|derivative|probability|theorem|logic puzzle|riddle|step by step|physics|chemistry|optimi[sz]e|trade-?offs?|analy[sz]e)\b/gi],
]
/** What a message asks for, read on this PC only. Null when it is not clear. */
export function taskOf(text: string): Task | null {
  if (text.trim().length < 24) return null
  const n = WORDS.map(([t, r]) => [t, new Set((text.match(r) ?? []).map(x => x.toLowerCase())).size] as const).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1])
  return n[0]?.[0] ?? null
}
export interface Tip { task: Task; model: Model; rank: number }
/** The user's own AI that ranks clearly best for this, unless they already use it. */
export function tipFor(task: Task, r: Rankings, mine: Model[], now: string | null): Tip | null {
  const all = lines(r), best = new Map<string, number>()
  for (const l of all) { const v = l[task]; if (v !== undefined) { const k = plain(l.name); best.set(k, Math.max(best.get(k) ?? 0, v)) } }
  const score = (m: Model) => best.get(plain(m.name)), l = mine.filter(m => score(m) !== undefined).sort((a, b) => score(b)! - score(a)!), top = l[0], cur = mine.find(m => m.key === now)
  if (!top || top.key === now || (cur && plain(cur.name) === plain(top.name))) return null
  const have = cur ? score(cur) : undefined
  // An AI nobody has ranked may well be better, and a few points are only noise.
  if (have === undefined || score(top)! - have < 20) return null
  return { task, model: top, rank: [...best.values()].filter(v => v > score(top)!).length + 1 }
}
