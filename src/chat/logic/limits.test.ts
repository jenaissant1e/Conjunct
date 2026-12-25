import { expect, test } from 'bun:test'
import type { Model, ProviderStatus } from '../../lib/types'
import { money, nextAi } from './limits'
const m = (key: string, brand: string, o: object = {}) => ({ key, provider: key.split(':')[0], brand, name: key, efforts: [], vision: false, ...o }) as unknown as Model
const p = (id: string, state = 'connected', enabled = true) => ({ id, state, enabled }) as unknown as ProviderStatus
const all = [m('claude:a', 'claude', { vision: true }), m('claude:b', 'claude'), m('opencode:go', 'zai'), m('antigravity:g', 'gemini', { vision: true }), m('opencode:vc-1/x', 'claude', { via: 'Mine' })], on = ['claude', 'opencode', 'antigravity'].map(x => p(x))
test('goes on with another plan, never another model of the one that is used up', () => {
  expect(nextAi(all, on, 'claude:a')?.key).toBe('opencode:go'); expect(nextAi(all, on, 'claude:a', { favorites: ['claude:b', 'antigravity:g'] })?.key).toBe('antigravity:g')
  expect(nextAi(all, on, 'opencode:go', { tried: ['opencode:go', 'claude:a'] })?.key).toBe('antigravity:g')
})
test('only connected AIs that can do the job count', () => {
  expect(nextAi(all, [p('claude'), p('opencode', 'signedOut'), p('antigravity', 'connected', false)], 'claude:a', { paid: false })).toBeNull()
  expect(nextAi(all, on, 'claude:a', { vision: true })?.key).toBe('antigravity:g')
})
test('own API keys are offered, but never taken without asking', () => {
  const only = [all[0], all[4]]; expect(nextAi(only, on, 'claude:a')?.key).toBe('opencode:vc-1/x'); expect(nextAi(only, on, 'claude:a', { paid: false })).toBeNull()
  expect(nextAi(only, [p('claude'), p('opencode', 'signedOut')], 'claude:a')?.key).toBe('opencode:vc-1/x')
})
test('amounts', () => { expect(money(0)).toBe('$0.00'); expect(money(.004)).toBe('<$0.01'); expect(money(1.5)).toBe('$1.50') })
