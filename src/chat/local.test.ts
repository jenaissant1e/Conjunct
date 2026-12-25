import { expect, test } from 'bun:test'
import type { Artifact } from '../lib/types'
import { fewerArtifacts } from './local'
const l = Array.from({ length: 300 }, (_, i) => ({ id: `a${i}`, sessionId: i % 50 === 0 ? 'open' : `s${i}` }) as Artifact)
test('the newest artifacts, those of the open chat and the one on screen stay', () => {
  const r = fewerArtifacts({ list: l, loaded: { '*': true, open: true, s7: true } }, 'open', 'a271', 100)
  expect(r.list.slice(0, 100)).toEqual(l.slice(0, 100)); expect(r.list.slice(100).map(a => a.id)).toEqual(['a100', 'a150', 'a200', 'a250', 'a271'])
  // The other chats are read again when they are opened.
  expect(r.loaded).toEqual({ open: true })
})
test('a list that fits is left alone', () => { const s = { list: l, loaded: {} }; expect(fewerArtifacts(s, 'open', null, 300)).toBe(s) })
