import { expect, test } from 'bun:test'
import type { Rankings } from '../lib/types'
import { dollars, leaders, lines, medals, plain, size, sorted } from './logic'

const row = (name: string, score: number, open = false) => ({ name, org: 'x', open, score, votes: 1 })
const r: Rankings = { at: 0, date: '', overall: [row('GPT-9 (Max)', 1500), row('Claude 9', 1490), row('GLM-9', 1400, true)], reasoning: [row('Claude 9', 1600), row('GPT-9 (Max)', 1500)], coding: [], web: [], agent: [], image: [], video: [],
  models: [{ name: 'OpenAI: GPT-9 (free)', context: 1000, input: 0, output: 0, created: 0 }, { name: 'OpenAI: GPT-9', context: 1_050_000, input: 4, output: 20, created: 100 }, { name: 'Z.ai: GLM 9', context: 200_000, input: 1, output: 2, created: 0 }] }
test('finds the same model under both names', () => { expect(plain('OpenAI: GPT-9 (Max)')).toBe(plain('GPT 9')); const l = lines(r, 200_000); expect(l[0]).toMatchObject({ rank: 1, context: 1_050_000, input: 4, reasoning: 1500, fresh: true }); expect(l[1].input).toBeUndefined() })
test('sorts best first and keeps the unknown last', () => { const l = lines(r); expect(sorted(l, 'price').map(x => x.name)).toEqual(['GLM-9', 'GPT-9 (Max)', 'Claude 9']); expect(sorted(l, 'reasoning').map(x => x.name)).toEqual(['Claude 9', 'GPT-9 (Max)', 'GLM-9']); expect(sorted(l, 'price', true)[2].name).toBe('Claude 9'); expect([...medals(l, 'price')]).toEqual([['GLM-9', 1], ['GPT-9 (Max)', 2]]) })
test('leaders only from what is known', () => { const l = leaders(lines(r)); expect(l.map(x => x.what)).toEqual(['Best overall', 'Reasoning', 'Cheapest in top 20', 'Best open model']); expect(l[2].name).toBe('GLM-9') })
test('numbers read well', () => { expect([size(1_050_000), size(262_144), size()]).toEqual(['1.1M', '262K', '–']); expect([dollars(0), dollars(.075), dollars(4), dollars()]).toEqual(['Free', '$0.07', '$4', '–']) })
