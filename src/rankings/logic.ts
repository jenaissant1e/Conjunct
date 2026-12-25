import type { RankModel, Rankings, RankRow } from '../lib/types'

export interface Line { name: string; org: string; open: boolean; votes: number; rank: number; overall: number; reasoning?: number; coding?: number; web?: number; agent?: number; context?: number; input?: number; output?: number; fresh: boolean }
export type Column = 'overall' | 'reasoning' | 'coding' | 'web' | 'agent' | 'context' | 'price'
/** "OpenAI: GPT-6.3 Astra (Max)" and "GPT 6.3 Astra" are the same model: no maker, no effort, no signs. */
export const plain = (n: string) => n.replace(/^[^:]{1,30}:\s+/, '').replace(/\([^)]*\)/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '')
const DAYS_NEW = 45

export function lines(r: Rankings, now = Date.now()): Line[] {
  const by = (l: RankRow[]) => new Map(l.map(x => [x.name, x.score])), list = new Map<string, RankModel>()
  for (const m of r.models) { const k = plain(m.name), o = list.get(k); if (!o || (!o.input && m.input)) list.set(k, m) } // a free copy must not hide the real price
  const reasoning = by(r.reasoning), coding = by(r.coding), web = by(r.web), agent = by(r.agent)
  return r.overall.map((x, i) => { const m = list.get(plain(x.name)); return { name: x.name, org: x.org, open: x.open, votes: x.votes, rank: i + 1, overall: x.score, reasoning: reasoning.get(x.name), coding: coding.get(x.name), web: web.get(x.name), agent: agent.get(x.name), context: m?.context || undefined, input: m?.input, output: m?.output, fresh: !!m && now - m.created * 1000 < DAYS_NEW * 86_400_000 } })
}
/** One price to compare by: three parts reading, one part writing. */
export const blended = (l: Line) => (l.input === undefined || l.output === undefined ? undefined : (l.input * 3 + l.output) / 4)
export const value = (l: Line, c: Column) => (c === 'price' ? blended(l) : l[c])
/** Best first; for prices that is the lowest. What is not known goes last. */
export function sorted(l: Line[], c: Column, turned = false): Line[] {
  const way = (c === 'price' ? 1 : -1) * (turned ? -1 : 1)
  return [...l].sort((a, b) => { const x = value(a, c), y = value(b, c); return x === undefined ? (y === undefined ? a.rank - b.rank : 1) : y === undefined ? -1 : (x - y) * way || a.rank - b.rank })
}
/** 1, 2 or 3 for the three best of a column. */
export function medals(l: Line[], c: Column): Map<string, number> { return new Map(sorted(l, c).filter(x => value(x, c) !== undefined).slice(0, 3).map((x, i) => [x.name, i + 1])) }
export const size = (n?: number) => (!n ? '–' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}K`)
export const dollars = (n?: number) => (n === undefined ? '–' : n === 0 ? 'Free' : `$${n < 1 ? +n.toFixed(2) || '<0.01' : +n.toFixed(2)}`)
export function leaders(l: Line[]): { what: string; name: string; value: string }[] {
  const top = l.slice(0, 20), best = (c: Column, from = l) => sorted(from, c).find(x => value(x, c) !== undefined), out: { what: string; name: string; value: string }[] = []
  const add = (what: string, x: Line | undefined, value: string) => { if (x) out.push({ what, name: x.name, value }) }, pts = (n?: number) => `${Math.round(n ?? 0)} points`
  let x = best('overall'); add('Best overall', x, pts(x?.overall)); x = best('reasoning'); add('Reasoning', x, pts(x?.reasoning)); x = best('coding'); add('Coding', x, pts(x?.coding)); x = best('agent'); add('Agents', x, `${(x?.agent ?? 0).toFixed(1)} score`)
  x = best('price', top); add('Cheapest in top 20', x, x ? `${dollars(blended(x))} per million` : ''); x = l.find(y => y.open); add('Best open model', x, pts(x?.overall))
  return out
}
