import { expect, test } from 'bun:test'
import type { ToolCall } from '../../lib/types'
import { antigravityLine, antigravitySteps, exploredLine, claudeLine, codexLine, count, gist, opencodeLine } from './flavor'

const t = (kind: ToolCall['kind'], o: Partial<ToolCall> = {}): ToolCall => ({ id: kind, kind, title: '', status: 'done', paths: [], ...o } as ToolCall)
test('Claude sums up what was done in a row', () => { expect(claudeLine([t('execute')])).toBe('Ran a command'); expect(claudeLine([t('execute'), t('execute'), t('edit')])).toBe('Ran 2 commands, edited a file'); expect(claudeLine([t('read'), t('execute', { status: 'running' })])).toBe('Running a command') })
test('Antigravity counts looking around and names the rest', () => {
  expect(antigravityLine(t('read', { paths: ['C:\\x\\main.ts'] }))).toBe('Explored file'); expect(antigravityLine(t('other', { title: 'hook_json_SessionStart' }))).toBe('Hook Json SessionStart'); expect(antigravityLine(t('edit', { paths: ['a/b.css'] }))).toBe('Edited b.css')
  const l = antigravitySteps([t('read'), t('read'), t('search'), t('execute'), t('read')]); expect(l.map(x => x.length)).toEqual([3, 1, 1]); expect(exploredLine(l[0])).toBe('Explored 2 files, 1 search')
})
test('Codex and OpenCode show the thing itself', () => { expect(codexLine(t('execute', { input: 'bun test\nmore' }))).toEqual(['Ran', 'bun test']); expect(opencodeLine(t('edit', { paths: ['src\\a.ts'] }))).toEqual(['←', 'Edit src/a.ts']) })
test('the gist of a thought', () => { expect(gist('**Checking files**\n\nlong text')).toBe('Checking files'); expect(gist('I look at `a`. Then b.')).toBe('I look at a.'); expect(gist('still going')).toBe('still going'); expect([count(9000), count(139_000)]).toEqual(['9s', '2m 19s']) })
