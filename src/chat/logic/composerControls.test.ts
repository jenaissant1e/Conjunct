import { describe, expect, test } from 'bun:test'
import type { ConfigWarning, OpenCodeAgent, ProjectRuleFile, RulesReport } from '../../lib/types'
import { agentModelNote, findAgents, fsTouchesRoot, groupAgents, groupRules, isWebRule, resolveSelectedAgent, ruleStatusText, showAgentSelector, showRulesButton } from './composerControls'

const file = (over: Partial<ProjectRuleFile> = {}): ProjectRuleFile => ({
  path: 'C:\\repo\\AGENTS.md',
  rel: 'AGENTS.md',
  source: 'AGENTS.md',
  loadedByAi: true,
  injectedByApp: false,
  ...over,
})

const warn = (over: Partial<ConfigWarning> = {}): ConfigWarning => ({
  path: 'C:\\repo\\opencode.json',
  rel: 'opencode.json',
  message: 'Could not read opencode.json',
  ...over,
})

const report = (files: ProjectRuleFile[] = [], warnings: ConfigWarning[] = []): RulesReport => ({ files, warnings })

const agent = (id: string, over: Partial<OpenCodeAgent> = {}): OpenCodeAgent => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  description: `${id} agent`,
  scope: 'builtin',
  ...over,
})

describe('showRulesButton', () => {
  test('is hidden in Chat, on home, with no root, or before report loads', () => {
    const nonEmpty = report([file()])
    expect(showRulesButton({ code: false, root: 'C:\\repo', report: nonEmpty })).toBe(false)
    expect(showRulesButton({ code: true, home: true, root: 'C:\\repo', report: nonEmpty })).toBe(false)
    expect(showRulesButton({ code: true, root: null, report: nonEmpty })).toBe(false)
    expect(showRulesButton({ code: true, root: '', report: nonEmpty })).toBe(false)
    expect(showRulesButton({ code: true, root: 'C:\\repo', report: null })).toBe(false)
  })

  test('is hidden when 0 files and 0 warnings, shown when >= 1 file or broken config warning', () => {
    expect(showRulesButton({ code: true, root: 'C:\\repo', report: report([], []) })).toBe(false)
    expect(showRulesButton({ code: true, root: 'C:\\repo', report: report([file()], []) })).toBe(true)
    expect(showRulesButton({ code: true, root: 'C:\\repo', report: report([], [warn()]) })).toBe(true)
    expect(showRulesButton({ code: true, home: false, root: 'C:\\repo', report: report([], [warn()]) })).toBe(true)
  })
})

describe('showAgentSelector', () => {
  test('is shown ONLY in Code with an OpenCode model', () => {
    expect(showAgentSelector({ code: true, root: 'C:\\repo', provider: 'opencode' })).toBe(true)
    expect(showAgentSelector({ code: true, home: false, root: 'C:\\repo', provider: 'opencode' })).toBe(true)
  })

  test('is hidden in Chat, with Antigravity, with no model, when home, or with no root', () => {
    expect(showAgentSelector({ code: false, root: 'C:\\repo', provider: 'opencode' })).toBe(false)
    expect(showAgentSelector({ code: true, root: 'C:\\repo', provider: 'antigravity' })).toBe(false)
    expect(showAgentSelector({ code: true, root: 'C:\\repo', provider: undefined })).toBe(false)
    expect(showAgentSelector({ code: true, home: true, root: 'C:\\repo', provider: 'opencode' })).toBe(false)
    expect(showAgentSelector({ code: true, root: null, provider: 'opencode' })).toBe(false)
    expect(showAgentSelector({ code: true, root: '', provider: 'opencode' })).toBe(false)
  })
})

describe('resolveSelectedAgent', () => {
  const agents = [agent('build'), agent('plan'), agent('reviewer', { scope: 'project' })]

  test('returns null selected and null missingId when unset or empty', () => {
    expect(resolveSelectedAgent(null, agents)).toEqual({ selected: null, missingId: null })
    expect(resolveSelectedAgent(undefined, agents)).toEqual({ selected: null, missingId: null })
    expect(resolveSelectedAgent('', agents)).toEqual({ selected: null, missingId: null })
    expect(resolveSelectedAgent('   ', agents)).toEqual({ selected: null, missingId: null })
  })

  test('returns the matching agent when present', () => {
    expect(resolveSelectedAgent('reviewer', agents)).toEqual({ selected: agents[2], missingId: null })
    expect(resolveSelectedAgent('plan', agents)).toEqual({ selected: agents[1], missingId: null })
  })

  test('returns missingId and falls back to null when chosen agent disappears', () => {
    expect(resolveSelectedAgent('deleted-agent', agents)).toEqual({ selected: null, missingId: 'deleted-agent' })
    expect(resolveSelectedAgent('reviewer', [])).toEqual({ selected: null, missingId: 'reviewer' })
  })
})

describe('ruleStatusText', () => {
  test('states clearly whether the active AI loads or skips each rule file', () => {
    expect(ruleStatusText(file({ loadedByAi: true, injectedByApp: false }), 'opencode')).toBe('Loaded by OpenCode')
    expect(ruleStatusText(file({ loadedByAi: true, injectedByApp: false }), 'antigravity')).toBe('Loaded by Antigravity')
    expect(ruleStatusText(file({ loadedByAi: false, injectedByApp: true }), 'opencode')).toBe('Sent as project rules (OpenCode skips this file)')
    expect(ruleStatusText(file({ loadedByAi: false, injectedByApp: true }), 'antigravity')).toBe('Sent as project rules (Antigravity skips this file)')
    expect(ruleStatusText(file({ loadedByAi: false, injectedByApp: false }), 'opencode')).toBe('Not loaded by AI')
    expect(ruleStatusText(file({ loadedByAi: false, injectedByApp: false }), 'antigravity')).toBe('Not loaded by AI')
  })
})

describe('agentModelNote', () => {
  test('formats override note only when agent defines a model', () => {
    expect(agentModelNote({ model: undefined })).toBeNull()
    expect(agentModelNote({ model: '' })).toBeNull()
    expect(agentModelNote({ model: '   ' })).toBeNull()
    expect(agentModelNote({ model: 'anthropic/claude-sonnet-4-5' })).toBe('Keeps your picked AI (ignores anthropic/claude-sonnet-4-5)')
  })
})

describe('fsTouchesRoot & groupAgents', () => {
  test('matches project or paths case- and slash-insensitively', () => {
    expect(fsTouchesRoot({ project: 'c:/Repo/', paths: [] }, 'C:\\repo')).toBe(true)
    expect(fsTouchesRoot({ project: 'C:\\other', paths: ['C:\\repo\\AGENTS.md'] }, 'C:\\repo')).toBe(true)
    expect(fsTouchesRoot({ project: 'C:\\other', paths: ['C:\\Users\\you\\.config\\opencode\\agents\\x.md'] }, 'C:\\repo', ['c:/Users/you/.config/opencode/agents/x.md'])).toBe(true)
    expect(fsTouchesRoot({ project: 'C:\\other', paths: ['C:\\other\\AGENTS.md'] }, 'C:\\repo')).toBe(false)
  })

  test('groups agents into builtin, project, and global', () => {
    const g = groupAgents([
      agent('build', { scope: 'builtin' }),
      agent('gardener', { scope: 'project' }),
      agent('plain', { scope: 'global' }),
      agent('plan', { scope: 'builtin' }),
    ])
    expect(g.builtin.map(a => a.id)).toEqual(['build', 'plan'])
    expect(g.project.map(a => a.id)).toEqual(['gardener'])
    expect(g.global.map(a => a.id)).toEqual(['plain'])
  })
})

describe('wider rules and agents', () => {
  const list = [agent('build'), agent('team/reviewer', { scope: 'project', description: 'Reads the diff' }), agent('scout', { scope: 'project', helper: true })]
  test('helpers are listed apart and can not be picked', () => {
    const g = groupAgents(list)
    expect([g.builtin, g.project, g.helpers].map(x => x.map(a => a.id))).toEqual([['build'], ['team/reviewer'], ['scout']])
    expect(resolveSelectedAgent('scout', list)).toEqual({ selected: null, missingId: 'scout' })
  })
  test('search looks at name, folder and description', () => {
    expect(findAgents(list, 'team DIFF').map(a => a.id)).toEqual(['team/reviewer'])
    expect(findAgents(list, '  ')).toHaveLength(3)
    expect(findAgents(list, 'nothing')).toEqual([])
  })
  test('rules from outside the folder are kept apart', () => {
    const g = groupRules([file(), file({ rel: '../AGENTS.md', outside: true })])
    expect([g.here.length, g.outside.length]).toEqual([1, 1])
    expect(isWebRule('https://a.b/c.md') && !isWebRule('C:\\https.md')).toBe(true)
  })
})
