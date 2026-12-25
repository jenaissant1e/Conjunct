import { expect, test } from 'bun:test'
import type { Preset } from '../lib/ipc'
import { byTag, NO_TAG, readTags, search } from './logic'
const p = (id: string, title: string, body = '', tags: string[] = []): Preset => ({ id, title, body, tags, created_at: '', updated_at: '', builtin: false })
const l = [p('1', 'Zebra', 'about stripes', ['Animals', 'work']), p('2', 'Ape', 'about trees', ['animals']), p('3', 'Loose')]
test('search looks at title, text and tags, and needs every word', () => {
  const ids = (q: string) => search(l, q).map(x => x.id).join('')
  expect([ids(''), ids('zeb'), ids('TREES'), ids('work'), ids('animals stripes'), ids('nope')]).toEqual(['123', '1', '2', '1', '1', ''])
})
test('groups follow the tags, whatever their case', () => {
  expect(byTag(l).map(([t, x]) => [t, x.map(y => y.id).join('')])).toEqual([['Animals', '21'], ['work', '1'], [NO_TAG, '3']]); expect(byTag([])).toEqual([])
})
test('tags are typed with commas', () => expect(readTags(' a, b c ,,')).toEqual(['a', 'b c']))
