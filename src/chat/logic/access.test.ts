import { describe, expect, test } from 'bun:test'
import { accessNote, cleanPattern, MODES, nextMode, ruleProblem, sortRules, startMode, type Rule } from './access'
const r = (x: Partial<Rule>): Rule => ({ effect: 'allow', kind: 'command', pattern: 'npm run *', ...x })
describe('modes', () => {
  test('Shift+Tab goes round Plan, Ask, Accept edits and never to Full', () => {
    expect([nextMode('read'), nextMode('ask'), nextMode('edits'), nextMode('full')]).toEqual(['ask', 'edits', 'read', 'read'])
    for (const m of MODES) expect(nextMode(m.id)).not.toBe('full')
  })
  test('Full is never the start mode', () => { expect(startMode({ defaultAccess: 'full' })).toBe('ask'); expect(startMode(null)).toBe('ask'); expect(startMode({ defaultAccess: 'edits' })).toBe('edits') })
  test('the Antigravity note', () => {
    expect(accessNote('ask', 'antigravity', true)).toContain('Undo'); expect(accessNote('ask', 'antigravity', false)).not.toContain('Undo')
    for (const [a, p] of [['ask', 'opencode'], ['edits', 'antigravity'], ['read', 'antigravity'], ['ask', undefined]] as const) expect(accessNote(a, p, true)).toBe('')
  })
})
describe('rules', () => {
  test('order shown is deny, ask, allow and keeps the rest', () => {
    expect(sortRules([r({}), r({ effect: 'ask' }), r({ effect: 'deny', pattern: 'a' }), r({ effect: 'deny', pattern: 'b' })]).map(x => x.effect + x.pattern[0])).toEqual(['denya', 'denyb', 'askn', 'allown'])
  })
  test('cleaning', () => {
    expect(cleanPattern('edit', ' .\\src\\**')).toBe('src/**'); expect(cleanPattern('web', 'https://GitHub.com/a?b')).toBe('github.com'); expect(cleanPattern('command', ' git push * ')).toBe('git push *')
  })
  test('accepts real rules', () => {
    for (const x of [{}, { kind: 'edit', pattern: 'src/**/*.ts' }, { kind: 'edit', pattern: '.env*' }, { kind: 'web', pattern: '*.example.com' }, { kind: 'web', pattern: 'localhost:3000' }, { kind: 'tool', pattern: 'mcp__files__*' }, { effect: 'deny', pattern: '*' }] as Partial<Rule>[]) expect(ruleProblem(r(x), [])).toBeNull()
  })
  test('refuses bad ones', () => {
    for (const x of [{ pattern: ' ' }, { pattern: '*' }, { pattern: ' * *' }, { pattern: 'a\nb' }, { pattern: 'x'.repeat(501) }, { kind: 'tool', pattern: '*' }, { kind: 'tool', pattern: 'two words' }, { kind: 'edit', pattern: 'C:\\x' }, { kind: 'edit', pattern: '/etc' }, { kind: 'edit', pattern: 'a/../../b' }, { kind: 'web', pattern: 'not a site' }, { kind: 'web', pattern: 'https://' }] as Partial<Rule>[]) expect(ruleProblem(r(x), [])).toBeString()
  })
  test('twins count per place', () => {
    const here = r({ project: 'C:\\Work\\a' })
    expect(ruleProblem(r({ project: 'c:/work/a/' }), [here])).toContain('already have'); expect(ruleProblem(r({ project: 'C:\\Work\\a', effect: 'deny' }), [here])).toContain('Allow')
    expect(ruleProblem(r({}), [here])).toBeNull()
  })
})
