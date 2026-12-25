import { expect, test } from 'bun:test'
import type { QueuedMessage } from './ipc'

// Its own copy: other tests put a stand-in in place of this module for the whole run.
const own = './api?switch', { api, installMock }: typeof import('./api') = await import(own)
test('each switch of the core starts from the file, not from what the other one remembered', async () => {
  let file: string | null = null, on = false; const asked: string[] = []
  const item = (text: string): QueuedMessage => ({ id: text, conversation_id: 'c', text, attachments: [], created_at: '2026-01-01T00:00:00Z', status: 'queued' })
  installMock(async (cmd, args) => { asked.push(cmd); if (cmd === 'settings_get') return { useRustCore: on }; if (cmd === 'core_read') return file; if (cmd === 'core_write') { file = args.text; return null } return [item('from rust')] }, () => () => {})
  await api.settingsGet(); await api.queuePush('c', 'one', [])
  expect((await api.queueList('c')).map(m => m.text)).toEqual(['one']); expect(asked).not.toContain('queue_push')
  on = true; await api.settingsGet(); expect((await api.queueList('c')).map(m => m.text)).toEqual(['from rust'])
  file = String(file).replaceAll('"one"', '"changed by rust"')
  on = false; await api.settingsGet(); expect((await api.queueList('c')).map(m => m.text)).toEqual(['changed by rust'])
})
