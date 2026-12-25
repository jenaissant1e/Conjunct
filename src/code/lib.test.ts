import { describe, expect, test } from 'bun:test'
import * as L from './lib'
import type { FsEntry, GitFile, Task } from '../lib/types'
const f = (path: string, dir = false): FsEntry => ({ name: L.base(path), path, dir, size: 1, ignored: false })
const g = (rel: string, status: GitFile['status'], staged = false): GitFile => ({ path: `E:\\p\\${rel.replace(/\//g, '\\')}`, rel, status, staged, added: 1, removed: 0 })

describe('paths', () => {
  test('compare without case or slash direction', () => {
    expect(L.norm('E:\\P\\A.ts')).toBe('e:/p/a.ts'); expect(L.norm('\\\\?\\E:\\P')).toBe('e:/p')
    expect(L.inside('E:/p', 'e:\\P\\x')).toBe(true); expect(L.inside('E:/p', 'E:/pq/x')).toBe(false)
    expect(L.rel('E:\\p', 'E:\\p\\src\\A.ts')).toBe('src/A.ts'); expect(L.rel('E:/p', 'D:/z')).toBe('D:/z')
  })
  test('names Windows refuses', () => {
    for (const n of ['', ' ', 'a/b', 'a?', 'nul', 'com1.txt', 'x.']) expect(L.badName(n)).not.toBeNull()
    for (const n of ['.env', 'a b.ts', 'console.ts']) expect(L.badName(n)).toBeNull()
  })
})
describe('tabs', () => {
  test('round trips', () => {
    expect(L.parseTab(L.diffTab('src/a:b.ts', true))).toEqual({ kind: 'diff', staged: true, rel: 'src/a:b.ts' })
    expect(L.parseTab('E:/a.ts')).toEqual({ kind: 'file', path: 'E:/a.ts' })
  })
  test('the same file never gets two tabs', () => {
    expect(L.canonTabs('E:/p', ['E:\\p\\a.ts', 'a.ts', 'e:/P/A.ts', L.PREVIEW], 'a.ts')).toEqual({ tabs: ['E:\\p\\a.ts', L.PREVIEW], active: 'E:\\p\\a.ts' })
  })
  test('every fixed tab round trips and has a name', () => {
    for (const id of [L.FILES, L.CHANGES, L.TERMINAL, L.BOARD, L.PREVIEW, L.EYE, L.SIDE, L.RUNNING, L.ARTIFACTS]) { expect(L.parseTab(id).kind).not.toBe('file'); expect(L.tabLabels([id])[0].name).not.toContain('vision') }
    expect(L.parseTab(L.artifactTab('a:1'))).toEqual({ kind: 'artifact', id: 'a:1' }); expect(L.parseTab(L.reviewTab('c'))).toEqual({ kind: 'review', id: 'c' })
    expect(L.parseTab('vision:toString').kind).toBe('file')
  })
  test('a chat is never offered the project tabs', () => {
    expect([L.EYE, L.SIDE, L.RUNNING, L.ARTIFACTS, L.artifactTab('1')].every(L.inChat)).toBe(true)
    expect([L.FILES, L.CHANGES, L.TERMINAL, L.BOARD, L.PREVIEW, 'E:/a.ts', L.diffTab('a', false)].some(L.inChat)).toBe(false)
  })
  test('closing the front tab shows its neighbour', () => {
    expect(L.dropTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ tabs: ['a', 'c'], active: 'c' }); expect(L.dropTab(['a', 'b', 'c'], 'c', 'c').active).toBe('b')
    expect(L.dropTab(['a', 'b'], 'a', 'b')).toEqual({ tabs: ['a'], active: 'a' }); expect(L.dropTab(['a'], 'a', 'a')).toEqual({ tabs: [], active: null }); expect(L.dropTab(['a'], 'a', 'z').tabs).toEqual(['a'])
  })
  test('restoring drops what cannot come back', () => {
    expect(L.keepTabs(['E:/a.ts', L.FILES, L.diffTab('a', false), L.reviewTab('c'), 'vision:gone', 7, 'E:/a.ts'], L.reviewTab('c'), false)).toEqual({ tabs: ['E:/a.ts', L.FILES], active: L.FILES })
    expect(L.keepTabs([L.SIDE, L.FILES, 'E:/a.ts'], L.SIDE, true)).toEqual({ tabs: [L.SIDE], active: L.SIDE }); expect(L.keepTabs('x', null, true)).toEqual({ tabs: [], active: null })
  })
  test('twins get a folder hint', () => {
    expect(L.tabLabels(['E:/p/a/index.ts', 'E:/p/b/index.ts', 'E:/p/c.ts']).map(x => x.hint)).toEqual(['a', 'b', ''])
  })
})
describe('tree', () => {
  const dirs = new Map([['e:/p', [f('E:\\p\\src', true), f('E:\\p\\z.md')]], ['e:/p/src', [f('E:\\p\\src\\a.ts')]]])
  test('flattens only open folders', () => {
    expect(L.flatten('E:/p', dirs, new Set()).map(r => r.entry.name)).toEqual(['src', 'z.md'])
    expect(L.flatten('E:/p', dirs, new Set(['e:/p/src'])).map(r => [r.entry.name, r.depth])).toEqual([['src', 0], ['a.ts', 1], ['z.md', 0]])
  })
  test('sorts folders first, numbers naturally', () => expect(L.sortEntries([f('a10'), f('a2'), f('z', true)]).map(e => e.name)).toEqual(['z', 'a2', 'a10']))
  test('ancestors', () => { expect(L.ancestors('E:/p', 'E:\\p\\a\\b\\c.ts')).toEqual(['E:/p', 'E:/p/a', 'E:/p/a/b']); expect(L.ancestors('E:/p', 'D:/x')).toEqual([]) })
  test('reloads only affected folders', () => {
    expect(L.dirsToReload(['E:\\p\\src\\a.ts'], ['e:/p', 'e:/p/src'])).toEqual(['e:/p/src'])
    expect(L.dirsToReload(['E:\\p\\src'], ['e:/p', 'e:/p/src']).sort()).toEqual(['e:/p', 'e:/p/src'])
    expect(L.dirsToReload(Array(201).fill('x'), ['e:/p'])).toEqual(['e:/p'])
  })
  test('windowing stays in range', () => { expect(L.windowed(1000, 26, 2600, 260, 2)).toEqual({ from: 98, to: 112 }); expect(L.windowed(3, 26, 0, 600)).toEqual({ from: 0, to: 3 }) })
})
describe('changes', () => {
  test('folders take the most important status inside', () => {
    const m = L.statusMap('E:/p', [g('src/a.ts', 'added'), g('src/x/b.ts', 'modified'), g('c.ts', 'deleted')])
    expect(m.files.get('e:/p/src/a.ts')).toBe('added'); expect(m.dirs.get('e:/p/src')).toBe('modified'); expect(m.dirs.has('e:/p')).toBe(false)
  })
  test('counts a half staged file once', () => expect(L.changedCount([g('a', 'modified', true), g('a', 'modified')])).toBe(1))
  test('branch names', () => { expect(L.badBranch('feat/new-thing')).toBeNull(); for (const b of ['a b', '-x', 'a..b', 'x.lock', 'x/', '']) expect(L.badBranch(b)).not.toBeNull() })
  test('dates', () => { const n = Date.UTC(2026, 5, 10); expect(L.ago(n - 5e3, n)).toBe('just now'); expect(L.ago(n - 7.2e6, n)).toBe('2 h ago'); expect(L.ago(n - 9e7, n)).toBe('yesterday') })
})
describe('commit message helper', () => {
  test('secret files are recognised', () => {
    for (const p of ['.env', 'a/.env.local', 'k/id_rsa', 'x/server.pem', 'auth.json', 'credentials.json']) expect(L.looksSecret(p)).toBe(true)
    for (const p of ['.env.example', 'src/keyboard.ts', 'secretary.md', 'auth.ts']) expect(L.looksSecret(p)).toBe(false)
  })
  test('line diff', () => {
    expect(L.lineDiff('a\nb\nc', 'a\nX\nc')).toBe(' a\n-b\n+X'); expect(L.lineDiff('a', 'a')).toBe('')
    expect(L.lineDiff('', 'n1\nn2')).toBe('+n1\n+n2'); expect(L.lineDiff('1\n2\n3', '1x\n2\n3x')).toBe('-1\n+1x\n@@\n-3\n+3x')
  })
  test('a huge file cannot push out the others', () => {
    const p = L.commitPrompt([{ rel: 'big', status: 'modified', diff: 'x'.repeat(1e6) }, { rel: 'small', status: 'added', diff: '+tiny' }], 3)
    expect(p.length).toBeLessThan(9500); expect(p).toContain('+tiny'); expect(p).toContain('3 more files')
  })
  test('cleans what models add', () => { expect(L.cleanMessage('```\nFix it\n\n- why\n```')).toBe('Fix it\n\n- why'); expect(L.cleanMessage('"Add x"')).toBe('Add x'); expect(L.cleanMessage('Commit message: Add x')).toBe('Add x') })
})
describe('text', () => {
  test('keeps line endings and BOM', () => {
    for (const raw of ['a\r\nb\r\n', '\ufeffa\nb', 'x']) { const d = L.decode(raw); expect(d.text.includes('\r')).toBe(false); expect(L.encode(d.text, d)).toBe(raw) }
  })
  test('minimal change rebuilds the target', () => {
    for (const [a, b] of [['hello world', 'hello big world'], ['aaa', 'aa'], ['', 'x'], ['abc', 'xyz'], ['aXa', 'aa']]) { const c = L.minimalChange(a, b)!; expect(a.slice(0, c.from) + c.insert + a.slice(c.to)).toBe(b) }
    expect(L.minimalChange('a', 'a')).toBeNull()
  })
  test('selection prompt survives code fences', () => { const p = L.selectionPrompt('a.md', 1, 3, '```js\nx\n```'); expect(p).toContain('````md'); expect(p).toContain('lines 1 to 3') })
})
describe('search', () => {
  test('groups by file and keeps the match visible', () => {
    const h = { path: 'E:/p/a', rel: 'a', line: 1, text: ' '.repeat(80) + 'y'.repeat(60) + 'needle rest', start: 140, end: 146 }
    expect(L.groupHits([h, { ...h, line: 2 }, { ...h, rel: 'b' }]).map(x => x.hits.length)).toEqual([2, 1])
    const [a, m, z] = L.hitParts(h); expect(a.length).toBe(15); expect(m).toBe('needle'); expect(z).toBe(' rest')
    expect(L.hitParts({ text: 'ab', start: 9, end: 20 })).toEqual(['ab', '', ''])
  })
})
describe('tasks', () => {
  const t = (id: string, status: Task['status']): Task => ({ id, status, text: id, createdAt: 0 }), all = [t('a', 'todo'), t('b', 'todo'), t('c', 'doing')]
  const show = (l: Task[]) => l.map(x => x.id + ':' + x.status).join(' ')
  test('moves between and inside columns', () => {
    expect(show(L.moveTask(all, 'a', 'doing', 0))).toBe('b:todo a:doing c:doing'); expect(show(L.moveTask(all, 'a', 'todo', 1))).toBe('b:todo a:todo c:doing')
    expect(L.moveTask(all, 'nope', 'done')).toBe(all)
  })
  test('keyboard', () => { expect(show(L.nudgeTask(all, 'b', 'up'))).toBe('b:todo a:todo c:doing'); expect(L.nudgeTask(all, 'a', 'left')).toBe(all); expect(show(L.nudgeTask(all, 'a', 'right'))).toBe('b:todo c:doing a:doing') })
})
describe('preview', () => {
  test('finds addresses through colour codes', () => {
    expect(L.localUrls('\x1b[32m➜\x1b[0m  Local: \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[0m\r\n http://0.0.0.0:3000 http://localhost:5173/ http://example.com:80')).toEqual(['http://localhost:3000/', 'http://localhost:5173/'])
  })
  test('accepts short forms, refuses the internet', () => {
    expect(L.previewUrl('5173')).toEqual({ url: 'http://localhost:5173/' }); expect(L.previewUrl(':3000/app')).toEqual({ url: 'http://localhost:3000/app' })
    expect(L.previewUrl('localhost:8080/x')).toEqual({ url: 'http://localhost:8080/x' })
    for (const u of ['https://example.com', 'javascript:alert(1)', '', 'http://localhost.evil.com', 'http://localhost@evil.com']) expect('error' in L.previewUrl(u)).toBe(true)
  })
  test('start commands', () => { expect(L.startCommands('{"scripts":{"dev":"vite","build":"x"}}', ['bun.lock'])).toEqual(['bun run dev']); expect(L.startCommands('nope', [])).toEqual([]) })
})
