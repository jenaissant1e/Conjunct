// Pure helpers for turning message parts into what the transcript shows.
import type { Message, Part, ToolCall, TurnEvent, Attachment } from '../../lib/types'

export type Segment =
  | { type: 'text'; key: string; text: string }
  | { type: 'thinking'; key: string; text: string }
  | { type: 'tools'; key: string; tools: ToolCall[] }
  | { type: 'memory'; key: string; notes: { title: string; path: string }[] }

/** Joins neighbouring tool calls (and neighbouring notes) into one segment. Blank text between them does not split a group. */
export function segments(parts: Part[]): Segment[] {
  const out: Segment[] = []
  parts.forEach((p, i) => {
    const last = out[out.length - 1]
    if (p.type === 'tool') {
      if (last?.type === 'tools') last.tools.push(p.tool)
      else out.push({ type: 'tools', key: `x${i}`, tools: [p.tool] })
    } else if (p.type === 'memory') {
      if (last?.type === 'memory') last.notes.push({ title: p.title, path: p.path })
      else out.push({ type: 'memory', key: `m${i}`, notes: [{ title: p.title, path: p.path }] })
    } else if (p.text.trim()) {
      if (last?.type === p.type) last.text += '\n\n' + p.text
      else out.push({ type: p.type, key: `${p.type}${i}`, text: p.text })
    }
  })
  return out
}

const n = (c: number, one: string, many = one + 's') => `${c} ${c === 1 ? one : many}`
/** "Edited 3 files, ran 2 commands" */
export function toolSummary(tools: ToolCall[]): string {
  const files = (kind: ToolCall['kind']) => {
    const l = tools.filter(t => t.kind === kind), paths = new Set(l.flatMap(t => (t.diff ? [t.diff.path] : t.paths)))
    return l.length ? paths.size || l.length : 0
  }
  const count = (kind: ToolCall['kind']) => tools.filter(t => t.kind === kind).length
  const bits: string[] = []
  const add = (c: number, text: string) => { if (c) bits.push(text) }
  add(files('edit'), `edited ${n(files('edit'), 'file')}`)
  add(files('delete'), `deleted ${n(files('delete'), 'file')}`)
  add(files('move'), `moved ${n(files('move'), 'file')}`)
  add(count('execute'), `ran ${n(count('execute'), 'command')}`)
  add(files('read'), `read ${n(files('read'), 'file')}`)
  add(count('search'), `searched ${n(count('search'), 'time')}`)
  add(count('fetch'), `opened ${n(count('fetch'), 'page')}`)
  const rest = count('other') + count('think')
  add(rest, `used ${n(rest, 'tool')}`)
  const s = bits.join(', ')
  return s ? s[0].toUpperCase() + s.slice(1) : 'Used tools'
}

export const textOf = (m: Message) => m.parts.flatMap(p => (p.type === 'text' ? [p.text] : [])).join('\n\n').trim()

export function duration(ms: number): string {
  if (ms < 950) return `${(ms / 1000).toFixed(1)} s`
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`
}
export function compact(v: number): string {
  if (v < 1000) return String(v)
  if (v < 999_500) return `${v < 9950 ? (v / 1000).toFixed(1).replace(/\.0$/, '') : Math.round(v / 1000)}K`
  return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`
}
export function fileSize(b: number): string {
  if (b < 1024) return `${b} B`
  if (b < 1048576) return `${Math.round(b / 1024)} KB`
  return `${(b / 1048576).toFixed(1)} MB`
}
export function ago(t: number, now = Date.now()): string {
  const m = Math.floor((now - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  if (m < 1440) return `${Math.floor(m / 60)} h ago`
  const d = Math.floor(m / 1440)
  if (d < 7) return d === 1 ? 'yesterday' : `${d} days ago`
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** Applies one engine event to a message that lives outside the main store (compare columns, second opinions). */
export function applyTurn(m: Message, e: TurnEvent): Message {
  switch (e.type) {
    case 'text': case 'thinking': {
      const last = m.parts[m.parts.length - 1]
      return last?.type === e.type
        ? { ...m, parts: [...m.parts.slice(0, -1), { type: e.type, text: last.text + e.delta }] }
        : { ...m, parts: [...m.parts, { type: e.type, text: e.delta }] }
    }
    case 'tool': {
      const i = m.parts.findIndex(p => p.type === 'tool' && p.tool.id === e.tool.id), part: Part = { type: 'tool', tool: e.tool }
      return { ...m, parts: i < 0 ? [...m.parts, part] : m.parts.map((p, j) => (j === i ? part : p)) }
    }
    case 'memory': return { ...m, parts: [...m.parts, { type: 'memory', title: e.title, path: e.path }] }
    case 'usage': return { ...m, usage: { used: e.used, size: e.size } }
    case 'end': return e.message
    default: return m
  }
}

export const mergeAttachments = (a: Attachment[], b: Attachment[]) => [...a, ...b.filter(x => !a.some(y => y.path === x.path))]
