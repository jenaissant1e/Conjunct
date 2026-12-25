import { expect, test } from 'bun:test'
import type { Model, Rankings } from '../lib/types'
import { taskOf, tipFor } from './best'

const m = (name: string): Model => ({ key: name, provider: 'opencode', id: name, name, brand: 'api', company: '', efforts: [] } as unknown as Model), row = (name: string, score: number) => ({ name, org: '', open: false, score, votes: 1 })
const r: Rankings = { at: 0, date: '', overall: [row('A', 3), row('B', 2), row('C (High)', 1)], coding: [row('A', 1500), row('C (High)', 1490), row('B', 1400)], reasoning: [], web: [], agent: [], image: [], video: [], models: [] }
test('reads the task from plain words', () => { expect(taskOf('Make a landing page for my bakery with css')).toBe('web'); expect(taskOf('Why does this python function throw an exception?')).toBe('coding'); expect(taskOf('Prove that this equation has two solutions')).toBe('reasoning'); expect(taskOf('Tell me about the history of Lisbon')).toBeNull(); expect(taskOf('fix code')).toBeNull() })
test('suggests only a clearly better AI the user has', () => { expect(tipFor('coding', r, [m('B'), m('C')], 'B')).toMatchObject({ model: { name: 'C' }, rank: 2 }); expect(tipFor('coding', r, [m('A'), m('C')], 'C')).toBeNull(); expect(tipFor('coding', r, [m('A'), m('B')], 'A')).toBeNull(); expect(tipFor('coding', r, [m('A'), m('Unknown')], 'Unknown')).toBeNull() })
