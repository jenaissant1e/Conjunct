import { expect, test } from 'bun:test'
import { tail } from './work'

test('long output keeps its end', () => {
  const t = tail(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n\n', 3)
  expect(t).toEqual({ text: 'line 28\nline 29\nline 30', hidden: 27 })
  expect(tail('one\ntwo')).toEqual({ text: 'one\ntwo', hidden: 0 }); expect(tail('')).toEqual({ text: '', hidden: 0 })
  const wide = tail('x'.repeat(9_000)); expect(wide.text.length).toBe(4_001); expect(wide.text[0]).toBe('…')
})
