import { describe, expect, test } from 'bun:test'
import type { NoteMeta, VaultGraph } from '../lib/types'
import { applyFilter, Layout, NO_FILTER, placeLabels, within, neighbours } from './graph'
import { countTasks, merge3, outline, parseLink, rank, resolveLink, score, splitFrontmatter, tagCounts, titleProblem, toggleTask, tree } from './notes'

const note = (id: string, o: Partial<NoteMeta> = {}): NoteMeta => ({ id, title: id.split('/').pop()!.replace('.md', ''), folder: id.split('/').slice(0, -1).join('/'), tags: [], links: [], pinned: false, mtime: 1, excerpt: '', author: 'you', ...o })

describe('links', () => {
  test('parses target, heading and alias', () => { expect(parseLink('Use Rust#Why|the choice')).toEqual({ target: 'Use Rust', heading: 'Why', alias: 'the choice' }); expect(parseLink('A')).toEqual({ target: 'A', heading: undefined, alias: undefined }) })
  test('resolves by id, title and file name, ignoring case', () => {
    const l = [note('Decisions/Use Rust.md'), note('Plan.md')]
    expect(resolveLink(l, 'use rust')?.id).toBe('Decisions/Use Rust.md'); expect(resolveLink(l, 'Decisions/Use Rust')?.id).toBe('Decisions/Use Rust.md'); expect(resolveLink(l, 'nope')).toBeUndefined(); expect(resolveLink(l, ' ')).toBeUndefined()
  })
})
describe('note text', () => {
  const text = '---\nby: ai\n---\n# One\n```\n# not a heading\n- [ ] not a task\n```\n- [ ] first\n  - [x] second\n1. [ ] third\n## [[Two|Second]] **part**\n'
  test('frontmatter round trips', () => { const s = splitFrontmatter(text); expect(s.head + s.body).toBe(text); expect(s.body.startsWith('# One')).toBe(true); expect(splitFrontmatter('--- a\nb').head).toBe('') })
  test('outline skips code and keeps absolute lines', () => { expect(outline(text)).toEqual([{ level: 1, text: 'One', line: 3 }, { level: 2, text: 'Second part', line: 11 }]) })
  test('toggles only the asked checkbox', () => {
    expect(countTasks(text)).toBe(3)
    expect(toggleTask(text, 1)).toBe(text.replace('[x] second', '[ ] second')); expect(toggleTask(text, 2)).toBe(text.replace('[ ] third', '[x] third')); expect(toggleTask(text, 9)).toBe(text)
  })
})
describe('merge', () => {
  const base = 'title\n\nfirst\nsecond\n'
  test('keeps both when they touch different lines', () => { expect(merge3(base, 'title\n\nFIRST\nsecond\n', base + '\nAI line\n')).toBe('title\n\nFIRST\nsecond\n\nAI line\n') })
  test('keeps both when both append', () => { const r = merge3(base, base + 'mine', base + '\nAI line\n')!; expect(r).toContain('mine'); expect(r).toContain('AI line') })
  test('reports a real conflict', () => expect(merge3(base, 'title\n\nmine\nsecond\n', 'title\n\ntheirs\nsecond\n')).toBeNull())
  test('one side unchanged', () => { expect(merge3(base, base, 'x')).toBe('x'); expect(merge3(base, 'y', base)).toBe('y') })
})
describe('lists', () => {
  test('nested tree and tag counts', () => { const t = tree([note('b.md'), note('A/x.md'), note('A/B/y.md')]); expect(t.folders[0].folders[0].path).toBe('A/B'); expect(t.notes.length).toBe(1); expect(tagCounts([note('a', { tags: ['x', 'x'] }), note('b', { tags: ['x', 'y'] })])[0]).toEqual({ tag: 'x', count: 2 }) })
  test('ranks prefix over scattered letters', () => { expect(rank([note('A rust log.md'), note('Rust.md'), note('Run usual test.md')], 'rust').map(n => n.title)).toEqual(['Rust', 'A rust log', 'Run usual test']); expect(score('zz', 'abc')).toBe(-1) })
  test('title rules', () => { expect(titleProblem('ok title')).toBeNull(); expect(titleProblem('a/b')).toContain("can't contain"); expect(titleProblem('  ')).toContain('title') })
})
describe('graph', () => {
  const node = (id: string, o = {}) => ({ id, title: id, kind: 'note' as const, folder: '', degree: 1, author: 'you' as const, ...o })
  const g: VaultGraph = { nodes: [node('a', { folder: 'F' }), node('b', { author: 'ai' }), node('c'), { ...node('t'), kind: 'tag' }, { ...node('m'), kind: 'missing' }], links: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }, { source: 'a', target: 't' }, { source: 'c', target: 'm' }] }
  const ids = (x: VaultGraph) => x.nodes.map(n => n.id).join('')
  test('filters', () => {
    expect(ids(applyFilter(g, { ...NO_FILTER, folder: 'F' }))).toBe('at'); expect(ids(applyFilter(g, { ...NO_FILTER, author: 'ai' }))).toBe('b'); expect(ids(applyFilter(g, { ...NO_FILTER, tag: 't' }))).toBe('at')
    expect(ids(applyFilter(g, { ...NO_FILTER, tags: false, missing: false }))).toBe('abc'); expect(applyFilter(g, { ...NO_FILTER, tags: false }).links.length).toBe(3)
    expect(ids(applyFilter(g, { ...NO_FILTER, around: 'a', steps: 1 }))).toBe('abt'); expect(within(neighbours(g), 'a', 2).size).toBe(4)
  })
  test('layout settles, stays finite, and separates nodes', () => {
    const nodes = Array.from({ length: 200 }, (_, i) => node('n' + i)), links = nodes.slice(1).map((n, i) => ({ source: n.id, target: 'n' + Math.floor(i / 4) })), l = new Layout(nodes, links)
    let n = 0; while (!l.settled && n++ < 1000) l.step()
    expect(l.settled).toBe(true); expect(l.pos.every(Number.isFinite)).toBe(true); expect(l.radius()).toBeLessThan(900)
    let min = Infinity; for (let i = 0; i < 200; i++) for (let j = 0; j < i; j++) min = Math.min(min, Math.hypot(l.pos[i * 3] - l.pos[j * 3], l.pos[i * 3 + 1] - l.pos[j * 3 + 1], l.pos[i * 3 + 2] - l.pos[j * 3 + 2]))
    expect(min).toBeGreaterThan(3)
  })
  test('labels never overlap', () => { const l = placeLabels([{ i: 0, x: 0, y: 0, w: 50, h: 14, p: 1 }, { i: 1, x: 20, y: 4, w: 50, h: 14, p: 2 }, { i: 2, x: 0, y: 40, w: 50, h: 14, p: 0 }], 9); expect(l.map(x => x.i)).toEqual([1, 2]) })
})
