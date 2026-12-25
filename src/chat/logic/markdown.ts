// Pure Markdown helpers: splitting a (possibly half-written) reply into blocks that can be memoised one by one.
import { lexer, type Token, type Tokens } from 'marked'

export type Block =
  | { type: 'html'; raw: string }
  | { type: 'code'; raw: string; lang: string; code: string; open: boolean }

const isOpenFence = (raw: string) => {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(raw)
  if (!m) return false
  const last = raw.trimEnd().split('\n')
  if (last.length < 2) return true
  const close = last[last.length - 1].trim()
  return !(close.length >= m[1].length && [...close].every(c => c === m[1][0]))
}

const toBlock = (t: Token): Block | null => {
  if (t.type === 'space' || t.type === 'def') return null
  if (t.type === 'code' && (t as Tokens.Code).codeBlockStyle !== 'indented') {
    const c = t as Tokens.Code, open = isOpenFence(c.raw)
    // While the closing fence is being typed, "`" or "``" would flash as code.
    const code = open ? c.text.replace(/\n[`~]{1,2}$/, '') : c.text
    return { type: 'code', raw: c.raw, lang: (c.lang ?? '').trim().split(/[\s{]/)[0].toLowerCase(), code, open }
  }
  return { type: 'html', raw: t.raw }
}

interface Item { raw: string; block: Block | null }
/** Keeps finished blocks between calls and re-reads only the tail, so a long streaming reply costs the same per update. */
export class Splitter {
  private text = ''
  private items: Item[] = []
  private defs = ''
  split(text: string): { blocks: Block[]; defs: string } {
    if (text !== this.text) {
      let keep: Item[] = []
      if (this.text && text.startsWith(this.text)) {
        // The last two real blocks can still change (a paragraph can become a table or heading, a list can go on).
        let real = 0, i = this.items.length
        while (i > 0 && real < 2) { i--; if (this.items[i].block) real++ }
        keep = this.items.slice(0, i)
      }
      const from = keep.reduce((n, x) => n + x.raw.length, 0)
      const tail = lexer(text.slice(from), { gfm: true }).map(t => ({ raw: t.raw, block: toBlock(t) }))
      const items = [...keep, ...tail]
      this.defs = items.filter(x => !x.block && x.raw.trim()).map(x => x.raw.trim()).join('\n')
      // marked normalises CRLF and tabs; when lengths drift the cache offsets would be wrong, so start over next time.
      this.items = items
      this.text = items.reduce((n, x) => n + x.raw.length, 0) === text.length ? text : ''
    }
    return { blocks: this.items.flatMap(x => (x.block ? [x.block] : [])), defs: this.defs }
  }
}
export const splitBlocks = (text: string) => new Splitter().split(text).blocks

/** Closes emphasis, inline code and links that are still being typed so markers do not flash. Last block of a live reply only. */
export function heal(raw: string): string {
  let s = raw.replace(/(^|\s)(\*{1,2}|_{1,2}|`|~~)$/, '$1')
  s = s.replace(/!?\[([^\]\n]*)\]\([^)\s]*$/, '$1')
  const line = s.slice(s.lastIndexOf('\n\n') + 1)
  const ticks = (line.match(/`/g) ?? []).length
  if (ticks % 2) return s + '`'
  const bare = line.replace(/`[^`]*`/g, '')
  if ((bare.match(/\*\*/g) ?? []).length % 2) s += '**'
  if ((bare.match(/~~/g) ?? []).length % 2) s += '~~'
  return s
}

const EXT = /\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|cs|cpp|cc|c|h|hpp|rb|php|swift|css|scss|less|html?|vue|svelte|json[c5]?|ya?ml|toml|lock|md|mdx|txt|sql|sh|ps1|bat|cmd|xml|svg|ini|env|cfg|conf|lua|luau|dart|r|gradle|csv)$/i
/** "src/app.ts:42" -> path + line, or null when it does not look like a file. */
export function parsePath(s: string): { path: string; line?: number } | null {
  const m = /^(.+?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(s.trim())
  if (!m) return null
  const path = m[1]
  if (path.length > 260 || /[<>"|?*`\n]/.test(path) || /^[a-z][\w+.-]+:\/\//i.test(path) || /^\s|\s{2}/.test(path)) return null
  const name = path.split(/[\\/]/).pop() ?? ''
  if (!EXT.test(name) && !/^(Dockerfile|Makefile|LICENSE|README|\.gitignore|\.env)$/.test(name)) return null
  if (/^\.\w+$/.test(path) && !/^\.(gitignore|env)$/.test(path)) return null       // ".json" alone is an extension, not a file
  const line = m[2] ?? m[3]
  return line ? { path, line: Number(line) } : { path }
}
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '')
/** Finds which project file a reply means: exact relative path, absolute path inside root, or a unique ending. */
export function resolvePath(path: string, root: string, files: string[]): string | null {
  const r = norm(root).replace(/\/$/, ''), p = norm(path)
  const rel = p.toLowerCase().startsWith(r.toLowerCase() + '/') ? p.slice(r.length + 1) : p
  if (/^([a-z]:)?\//i.test(rel) || rel.split('/').includes('..')) return null
  const low = rel.toLowerCase()
  const hit = files.find(f => norm(f).toLowerCase() === low) ?? (() => {
    const l = files.filter(f => norm(f).toLowerCase().endsWith('/' + low))
    return l.length === 1 ? l[0] : undefined
  })()
  return hit ? `${root.replace(/[\\/]$/, '')}\\${norm(hit).replace(/\//g, '\\')}` : null
}
/** http/https only. */
export function safeUrl(u: string | null | undefined): string | null {
  try { const x = new URL(u ?? ''); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null } catch { return null }
}
