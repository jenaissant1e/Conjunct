import { expect, test } from 'bun:test'
import type { Message, ToolCall } from '../../lib/types'
import { helpersIn, isTodo, todosIn, toolHelperLog } from './steps'

const tool = (id: string, input: unknown, o: Partial<ToolCall> = {}): Message['parts'][number] => ({ type: 'tool', tool: { id, title: 'x', kind: 'other', status: 'done', paths: [], input: typeof input === 'string' ? input : JSON.stringify(input), ...o } })
const msg = (parts: Message['parts'], status: Message['status'] = 'done'): Message => ({ id: 'm', role: 'assistant', createdAt: 1, status, parts })

test('the newest to-do list counts', () => {
  const m = msg([tool('a', { todos: [{ content: 'One', status: 'in_progress' }] }), tool('b', { command: 'ls' }), tool('c', { todos: [{ content: 'One', status: 'completed' }, { content: ' Two ', status: 'odd' }, {}] })])
  expect(todosIn(m)).toEqual([{ text: 'One', state: 'completed' }, { text: 'Two', state: 'pending' }])
  expect(todosIn(msg([tool('a', '{"todos": broken')]))).toBeNull(); expect(todosIn(undefined)).toBeNull()
  expect(isTodo((m.parts[0] as any).tool)).toBe(true); expect(isTodo((m.parts[1] as any).tool)).toBe(false)
})
test('agents started with a task tool', () => {
  const task = { description: 'Check the tests', prompt: 'Run them', subagent_type: 'general' }
  const m = msg([tool('t', task, { status: 'running' }), tool('u', task, { status: 'failed' }), tool('v', { prompt: 'a cat', size: 1 }), tool('w', task, { output: '<task_result>\nAll pass\n</task_result>' })], 'streaming')
  expect(helpersIn([m]).map(h => [h.id, h.name, h.task, h.state])).toEqual([['tool:t', 'Check the tests', 'general', 'working'], ['tool:u', 'Check the tests', 'general', 'failed'], ['tool:w', 'Check the tests', 'general', 'done']])
  expect(helpersIn([{ ...m, status: 'cancelled' }])[0].state).toBe('stopped')
  expect(toolHelperLog([m], 'tool:w')!.parts).toEqual([{ type: 'text', text: '**Its job**\n\nRun them' }, { type: 'text', text: '**Its answer**\n\nAll pass' }])
  expect(toolHelperLog([m], 'tool:none')).toBeNull()
})
