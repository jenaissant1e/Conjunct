import { afterAll, beforeEach, expect, test } from 'bun:test'
import { useLocal } from '../chat/local'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Session, SessionMeta } from '../lib/types'
import { applyPreset } from './library'

const real = api.sessionUpdate, before = useStore.getState(), chat = (id: string): Session => ({ id, space: 'chat', title: id, createdAt: 0, updatedAt: 0, pinned: false, archived: false, access: 'ask', messageCount: 0, preview: '', messages: [] })
afterAll(() => { api.sessionUpdate = real; useStore.setState(before, true); useLocal.setState({ newPreset: null }) })
beforeEach(() => useStore.setState({ session: chat('a'), sessions: [chat('a'), chat('b')] }))

test('the last choice wins, however long the earlier one takes to save', async () => {
  const saved: (string | null | undefined)[] = []
  api.sessionUpdate = async (id, patch) => { await Bun.sleep(patch.preset === 'one' ? 30 : 1); saved.push(patch.preset); const m: SessionMeta = { ...chat(id), preset: patch.preset ?? undefined }; return m }
  await Promise.all([applyPreset('one'), applyPreset('two')]); expect(saved).toEqual(['one', 'two']); expect(useStore.getState().session?.preset).toBe('two')
  await applyPreset(null); expect(useStore.getState().session?.preset).toBeUndefined()
})
test('a choice stays with the chat it was made in', async () => {
  api.sessionUpdate = async (id, patch) => { await Bun.sleep(10); return { ...chat(id), preset: patch.preset ?? undefined } }
  const done = applyPreset('one'); useStore.setState({ session: chat('b') }); await done
  expect(useStore.getState().session?.preset).toBeUndefined(); expect(useStore.getState().sessions.map(s => s.preset)).toEqual(['one', undefined])
})
test('a failed save does not block the next choice', async () => {
  let n = 0; api.sessionUpdate = async (id, patch) => { if (!n++) throw new Error('disk full'); return { ...chat(id), preset: patch.preset ?? undefined } }
  await applyPreset('one'); expect(useStore.getState().session?.preset).toBeUndefined(); await applyPreset('two'); expect(useStore.getState().session?.preset).toBe('two')
})
test('without a chat it waits for the next new one', async () => {
  useStore.setState({ session: null }); await applyPreset('one'); expect(useLocal.getState().newPreset).toBe('one'); await applyPreset(null); expect(useLocal.getState().newPreset).toBeNull()
})
