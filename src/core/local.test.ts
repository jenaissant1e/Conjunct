import { expect, test } from 'bun:test'
import { localCore, type Files } from './local'

test('a broken queue file is kept once, then replaced by an empty one', async () => {
  const disk: Record<string, string | undefined> = { queues: '{ broken' }, copies: string[] = []
  const files: Files = { read: async n => disk[n] ?? null, write: async (n, t) => { disk[n] = t }, backup: async n => { copies.push(disk[n] ?? '') }, readJson: async () => '', writeJson: async () => undefined }
  for (let start = 0; start < 3; start++) expect(await localCore(files, () => undefined).queue_list({ conversationId: 'a' })).toEqual([])
  expect(copies).toEqual(['{ broken'])
})
