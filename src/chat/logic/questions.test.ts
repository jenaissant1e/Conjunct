import { expect, test } from 'bun:test'
import type { Message } from '../../lib/types'
import { answerText, parseQuestions, questionsIn } from './questions'

const reply = (parts: Message['parts'], status: Message['status'] = 'done') => ({ role: 'assistant' as const, status, parts })
const block = (j: unknown) => '```vision-questions\n' + JSON.stringify(j) + '\n```'
const Q = { questions: [{ header: 'Stack', question: 'Which stack?', options: [{ label: 'HTML', description: 'No build', recommended: true }, 'React'] }] }

test('a block in a finished reply', () => {
  const q = questionsIn(reply([{ type: 'text', text: `Before I start:\n\n${block(Q)}` }]))!
  expect(q).toEqual([{ header: 'Stack', question: 'Which stack?', multiple: false, options: [{ label: 'HTML', description: 'No build', recommended: true }, { label: 'React', description: '', recommended: false }] }])
  expect(questionsIn(reply([{ type: 'text', text: block(Q) }], 'streaming'))).toBeNull()
  expect(questionsIn(reply([{ type: 'text', text: 'What do you think?' }]))).toBeNull()
  expect(questionsIn(undefined)).toBeNull()
})
test("an AI's own question tool that found nobody", () => {
  const input = JSON.stringify({ questions: [{ is_multi_select: true, options: ['(Recommended) Static HTML', 'Next.js'], question: 'Which stack?' }] })
  const tool = (status: 'failed' | 'done') => ({ type: 'tool' as const, tool: { id: 'a', title: 'Run ask_question', kind: 'other' as const, status, input, paths: [] } })
  expect(questionsIn(reply([tool('failed'), { type: 'text', text: 'Which stack?' }]))![0]).toEqual({ header: '', question: 'Which stack?', multiple: true, options: [{ label: 'Static HTML', description: '', recommended: true }, { label: 'Next.js', description: '', recommended: false }] })
  expect(questionsIn(reply([tool('done')]))).toBeNull()
})
test('damaged or odd input asks nothing', () => {
  for (const t of ['', '{', '[]', '{"questions":[]}', '{"questions":[{"options":["a"]}]}', 'null', '3']) expect(parseQuestions(t)).toBeNull()
  expect(parseQuestions('{"question":"Name?"}')![0].options).toEqual([])
  expect(parseQuestions(JSON.stringify([{ question: 'x', options: ['a', 'a', '', null, 5] }]))![0].options.map(o => o.label)).toEqual(['a'])
})
test('answers go back in one message', () => {
  const q = parseQuestions(JSON.stringify([{ header: 'Stack', question: 'Which stack?', options: ['A', 'B'] }, { question: 'What look?', options: [] }, { header: 'Name', question: 'Name?' }]))!
  expect(answerText(q, [{ picked: ['A', 'B'], own: '' }, { picked: [], own: ' Dark ' }, undefined])).toBe('Stack: A, B\nWhat look?: Dark\nName: You decide')
  expect(answerText(q.slice(0, 1), [{ picked: ['A'], own: 'with tests' }])).toBe('A, with tests')
})
