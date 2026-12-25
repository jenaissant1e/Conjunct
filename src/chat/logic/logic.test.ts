import { describe, expect, test } from 'bun:test'
import { heal, parsePath, resolvePath, safeUrl, splitBlocks, Splitter } from './markdown'
import { applyTurn, compact, duration, segments, toolSummary } from './parts'
import { rank, replaceTrigger, triggerAt } from './triggers'
import { diffLines, diffStat, hunks } from './diff'
import { groupModels } from './models'
import { fixFor } from './errors'
import { COMMANDS, findCommand, ownCommands, parseCommand, uniqueLive } from './commands'
import type { Message, Model, ToolCall } from '../../lib/types'

const tool = (id: string, kind: ToolCall['kind'], paths: string[] = []): ToolCall => ({ id, title: id, kind, status: 'done', paths })

describe('blocks', () => {
  const doc = '# Hi\n\nSome *text* here.\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n- one\n\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n~~~\nplain\n~~~\nEnd [x][1]\n\n[1]: https://a.b\n'
  test('splits and keeps blank lines inside fences', () => {
    const b = splitBlocks(doc)
    expect(b.map(x => x.type)).toEqual(['html', 'html', 'code', 'html', 'html', 'code', 'html'])
    expect(b[2]).toMatchObject({ lang: 'ts', code: 'const a = 1\n\nconst b = 2', open: false })
  })
  test('an unclosed fence is one open code block', () => {
    const b = splitBlocks('Look:\n\n```python title="x"\nprint(1)\n\n# not a heading')
    expect(b).toHaveLength(2)
    expect(b[1]).toMatchObject({ type: 'code', lang: 'python', open: true, code: 'print(1)\n\n# not a heading' })
    expect(splitBlocks('```')[0]).toMatchObject({ type: 'code', open: true, code: '' })
  })
  test('a half-typed closing fence never shows as code', () => {
    expect(splitBlocks('```js\na\n``')[0]).toMatchObject({ code: 'a', open: true })
    expect(splitBlocks('```js\na\n```')[0]).toMatchObject({ code: 'a', open: false })
  })
  test('longer fences may contain shorter ones', () => {
    const b = splitBlocks('````md\n```js\nx\n```\n````\nafter')
    expect(b).toHaveLength(2); expect(b[0]).toMatchObject({ lang: 'md', open: false })
  })
  test('streaming in any chunk size ends at the same result', () => {
    for (const step of [1, 3, 7, 40]) {
      const s = new Splitter(); let r = s.split('')
      for (let i = step; i < doc.length + step; i += step) r = s.split(doc.slice(0, i))
      expect(r).toEqual(new Splitter().split(doc))
    }
  })
  test('CRLF does not corrupt the cache', () => {
    const t = 'a\r\n\r\nb\r\n\r\nc\r\n\r\nd', s = new Splitter()
    for (let i = 1; i <= t.length; i++) s.split(t.slice(0, i))
    expect(s.split(t).blocks.map(b => b.raw.trim())).toEqual(['a', 'b', 'c', 'd'])
  })
  test('finished blocks keep their identity', () => {
    const s = new Splitter(), a = s.split('a\n\nb\n\nc\n\nd').blocks, b = s.split('a\n\nb\n\nc\n\nd more').blocks
    expect(b[0]).toBe(a[0]); expect(b[1]).toBe(a[1])
  })
  test('heal', () => {
    expect(heal('a **bol')).toBe('a **bol**'); expect(heal('use `x')).toBe('use `x`'); expect(heal('a **')).toBe('a ')
    expect(heal('see [docs](https://exa')).toBe('see docs'); expect(heal('done **b** `c`')).toBe('done **b** `c`')
  })
})
describe('paths and links', () => {
  test('parsePath', () => {
    expect(parsePath('src/app.ts:42')).toEqual({ path: 'src/app.ts', line: 42 })
    expect(parsePath('E:\\x\\a.rs')).toEqual({ path: 'E:\\x\\a.rs' })
    for (const x of ['npm install', 'https://a.b/c.ts', 'foo()', '.json', 'a|b.ts']) expect(parsePath(x)).toBeNull()
  })
  test('resolvePath stays inside the project', () => {
    const f = ['src/app.ts', 'src/a/util.ts', 'src/b/util.ts', 'src/a/only.ts']
    expect(resolvePath('./src/app.ts', 'E:\\p', f)).toBe('E:\\p\\src\\app.ts')
    expect(resolvePath('E:/p/src/app.ts', 'E:\\p', f)).toBe('E:\\p\\src\\app.ts')
    expect(resolvePath('only.ts', 'E:\\p', f)).toBe('E:\\p\\src\\a\\only.ts')
    for (const x of ['util.ts', '../x.ts', 'C:/Windows/a.ts']) expect(resolvePath(x, 'E:\\p', f)).toBeNull()
  })
  test('safeUrl', () => {
    expect(safeUrl('https://a.b')).toBe('https://a.b/')
    for (const u of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,x', '/x', null]) expect(safeUrl(u)).toBeNull()
  })
})
describe('parts', () => {
  test('groups consecutive tools and ignores blank text', () => {
    const s = segments([{ type: 'thinking', text: 'hm' }, { type: 'tool', tool: tool('1', 'edit') }, { type: 'text', text: '\n' }, { type: 'tool', tool: tool('2', 'execute') }, { type: 'text', text: 'ok' }, { type: 'memory', title: 'N', path: 'p' }])
    expect(s.map(x => x.type)).toEqual(['thinking', 'tools', 'text', 'memory'])
  })
  test('summary counts distinct files', () => {
    expect(toolSummary([tool('1', 'edit', ['a']), tool('2', 'edit', ['a']), tool('3', 'edit', ['b']), tool('4', 'execute'), tool('5', 'execute')])).toBe('Edited 2 files, ran 2 commands')
    expect(toolSummary([tool('1', 'read', ['a'])])).toBe('Read 1 file')
  })
  test('applyTurn', () => {
    let m: Message = { id: 'm', role: 'assistant', createdAt: 0, parts: [] }
    const b = { sessionId: 's', messageId: 'm' }
    m = applyTurn(m, { ...b, type: 'text', delta: 'a' }); m = applyTurn(m, { ...b, type: 'text', delta: 'b' })
    m = applyTurn(m, { ...b, type: 'tool', tool: tool('1', 'read') }); m = applyTurn(m, { ...b, type: 'tool', tool: { ...tool('1', 'read'), status: 'failed' } })
    expect(m.parts).toHaveLength(2); expect(m.parts[0]).toEqual({ type: 'text', text: 'ab' })
  })
  test('numbers', () => {
    expect([compact(999), compact(1200), compact(131072), compact(1048576)]).toEqual(['999', '1.2K', '131K', '1M'])
    expect([duration(400), duration(12300), duration(65000), duration(3.7e6)]).toEqual(['0.4 s', '12 s', '1 min 5 s', '1 h 1 min'])
  })
})
describe('menus', () => {
  test('triggers', () => {
    expect(triggerAt('/rev', 4)).toMatchObject({ kind: '/', query: 'rev' })
    expect(triggerAt('see @src/a', 10)).toMatchObject({ kind: '@', query: 'src/a', start: 4 })
    for (const [t, c] of [['a/b', 3], ['me@mail', 7], ['@a b', 4], ['hi /x', 5]] as const) expect(triggerAt(t, c)).toBeNull()
  })
  test('replace keeps text after the caret', () => {
    const t = triggerAt('fix @ut now', 7)!
    expect(replaceTrigger('fix @ut now', t, '@src/util.ts')).toEqual({ text: 'fix @src/util.ts now', caret: 17 })
    expect(replaceTrigger('/x', triggerAt('/x', 2)!, '')).toEqual({ text: '', caret: 0 })
  })
  test('rank prefers file names', () => {
    expect(rank(['src/app/readme.md', 'src/App.tsx', 'lib/snapper.ts'], 'app', x => x)[0]).toBe('src/App.tsx')
    expect(rank(['abc'], 'zz', x => x)).toEqual([])
  })
})
describe('diff', () => {
  test('lines, hunks, stats', () => {
    const a = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n'), d = diffLines(a, a.replace('l15', 'new'))
    expect(diffStat(d)).toEqual({ added: 1, removed: 1 }); const h = hunks(d)
    expect(h[0]).toMatchObject({ type: 'gap', text: '12 unchanged lines' }); expect(h.filter(l => l.type === 'same')).toHaveLength(6)
    expect(diffStat(diffLines(null, 'a\nb\n'))).toEqual({ added: 2, removed: 0 }); expect(diffLines('a\r\n', 'a\n')).toHaveLength(1)
  })
})
describe('models and errors', () => {
  const m = (id: string, company: string, x: Partial<Model> = {}): Model => ({ key: `opencode:${id}`, provider: 'opencode', id, name: id, brand: 'openai', company, efforts: [], free: false, vision: false, ...x })
  const l = [m('GPT', 'OpenAI'), m('Claude Opus', 'Anthropic'), m('Gemini', 'Google', { free: true, provider: 'antigravity' })]
  test('groups', () => {
    expect(groupModels(l, ['opencode:Gemini'], '').map(g => g.label)).toEqual(['Favourites', 'Anthropic', 'OpenAI'])
    expect(groupModels(l, [], 'free').flatMap(g => g.models.map(x => x.id))).toEqual(['Gemini'])
    expect(groupModels(l, [], 'anthropic opus')).toHaveLength(1); expect(groupModels(l, [], 'zzz')).toEqual([])
  })
  test('fixes', () => {
    expect(fixFor('Antigravity is signed out. Open Connections to sign in.')).toBe('connections')
    expect(fixFor('You reached the 5 hour limit')).toBe('usage'); expect(fixFor('Context window exceeded the limit')).toBe('new'); expect(fixFor('odd')).toBeNull()
  })
})
describe('commands', () => {
  const all = { code: true, session: true, messages: true, answered: true, project: true, efforts: true, checkpoints: true, figures: true }
  const none = { code: false, session: false, messages: false, answered: false, project: false, efforts: false, checkpoints: false, figures: false }
  test('parsing', () => {
    expect(parseCommand('/Goal ship\nit ')).toEqual({ name: 'goal', args: 'ship\nit' })
    expect(parseCommand('/new')).toEqual({ name: 'new', args: '' }); expect(parseCommand('/git:commit now')).toEqual({ name: 'git:commit', args: 'now' })
    for (const t of ['hi /new', '/etc/hosts', '/', '/ new', '//x', '']) expect(parseCommand(t)).toBeNull()
  })
  test('names are unique', () => { const n = COMMANDS.flatMap(c => [c.name, ...(c.aliases ?? [])]); expect(new Set(n).size).toBe(n.length) })
  test('hides what cannot work', () => {
    const n = ownCommands(none, []).map(c => c.name)
    for (const x of ['new', 'plan', 'init', 'permissions', 'diff', 'compact', 'effort', 'rewind', 'context']) expect(n).not.toContain(x)
    expect(n).toContain('help'); expect(ownCommands(all, [])).toHaveLength(COMMANDS.length)
  })
  test('the engine and skills win a clash, by name only', () => {
    const own = ownCommands(all, [{ name: 'Compact' }, { name: 'new' }], ['review'])
    expect(findCommand('compact', own)).toBeNull(); expect(findCommand('review', own)).toBeNull()
    expect(findCommand('new', own)).toBeNull(); expect(findCommand('clear', own)?.id).toBe('new'); expect(findCommand('COST', own)?.id).toBe('context')
  })
  test('permission commands stay ours', () => {
    const live = [{ name: 'Plan', description: '', provider: 'antigravity' as const }]
    expect(uniqueLive(live)).toEqual([]); expect(findCommand('plan', ownCommands(all, live, ['permissions']))?.id).toBe('plan'); expect(findCommand('permissions', ownCommands(all, live, ['permissions']))?.id).toBe('permissions')
  })
  test('uniqueLive', () => { const c = { description: '', provider: 'opencode' as const }; expect(uniqueLive([{ ...c, name: 'a' }, { ...c, name: 'A' }, { ...c, name: 'b' }])).toHaveLength(2) })
})
test('the Rust core knows every command of ours, so no skill of another app takes one', async () => {
  const list = /const OWN_COMMANDS: \[&str; \d+\] = \[([\s\S]*?)\];/.exec(await Bun.file(new URL('../../../src-tauri/src/extend.rs', import.meta.url)).text())?.[1] ?? ''
  expect([...list.matchAll(/"([^"]+)"/g)].map(m => m[1]).sort()).toEqual(COMMANDS.flatMap(c => [c.name, ...(c.aliases ?? [])]).sort())
})
