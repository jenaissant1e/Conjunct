import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { brandOf, isLocal, PRESETS } from './apis'

test('presets use safe addresses and have a logo', () => {
  for (const p of PRESETS) {
    if (p.url) expect(p.url.startsWith('https://') || isLocal(p.url)).toBe(true)
    if (p.url && !isLocal(p.url)) expect(p.keys?.startsWith('https://')).toBe(true)
    expect(existsSync(`public/logos/${p.brand}.svg`)).toBe(true)
  }
})
test('only real local addresses count as local', () => {
  expect(isLocal('http://localhost:11434/v1')).toBe(true)
  expect(isLocal('https://localhost.evil.com/v1')).toBe(false)
})
test('the maker is read from the model id', () => {
  expect([brandOf('meta-llama/llama-4'), brandOf('openai/gpt-oss-120b'), brandOf('groq/llama-3'), brandOf('mistral-large')]).toEqual(['meta', 'openai', 'meta', 'api'])
})
