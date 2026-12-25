import { useEffect, useMemo, useRef, useState } from 'react'
import { CaseSensitive, ChevronRight, Filter, Regex } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { SearchHit } from '../lib/types'
import { cx, IconButton, Spinner, TextField } from '../ui'
import { usePanel } from '../panel/state'
import { FileIcon } from './FilesPanel'
import * as L from './lib'
import { onFs, useRoot } from './ws'

// Kept outside React so the last search is still there when the tab is reopened.
const last = { root: '', q: '', regex: false, matchCase: false, include: '', filter: false, hits: null as SearchHit[] | null }
const SHOWN = 400
let answered = 0
/** `children` (the file tree) fill the place of the matches until something is typed. */
export default function SearchPanel({ children }: { children: React.ReactNode }) {
  const root = useRoot()!
  if (last.root !== root) Object.assign(last, { root, q: '', hits: null })
  const [q, setQ] = useState(last.q), [regex, setRegex] = useState(last.regex), [matchCase, setCase] = useState(last.matchCase), [include, setInclude] = useState(last.include), [filter, setFilter] = useState(last.filter)
  const [hits, setHits] = useState<SearchHit[] | null>(last.hits), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [closed, setClosed] = useState<Set<string>>(new Set()), [limit, setLimit] = useState(SHOWN)
  const n = useRef(0), box = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
  const inc = filter ? include.trim() : ''
  Object.assign(last, { q, regex, matchCase, include, filter, hits })
  const run = async (quiet = false) => {
    const id = ++n.current
    if (!q.trim()) { setHits(null); setErr(null); setBusy(false); return }
    if (!quiet) setBusy(true)
    try { const r = await api.fsSearch(root, q, { regex, matchCase, include: inc || undefined }); if (id === n.current) { setHits(r); setErr(null) } }
    catch (e) { if (id === n.current) { setErr(e instanceof Error ? e.message : String(e)); setHits(null) } }
    finally { if (id === n.current) setBusy(false) }
  }
  const latest = useRef(run); latest.current = run
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; if (last.hits) return }
    setLimit(SHOWN); const t = setTimeout(() => void latest.current(), 220); return () => clearTimeout(t)
  }, [root, q, regex, matchCase, inc])
  useEffect(() => { let t: ReturnType<typeof setTimeout> | undefined; const off = onFs(() => { clearTimeout(t); t = setTimeout(() => void latest.current(true), 900) }); return () => { clearTimeout(t); off(); n.current++ } }, [])
  const asked = usePanel(p => p.search)
  useEffect(() => { if (asked === answered) return; answered = asked; const i = box.current?.querySelector('input'); i?.focus(); i?.select() }, [asked])

  const groups = useMemo(() => L.groupHits((hits ?? []).slice(0, limit)), [hits, limit])
  const fileCount = useMemo(() => new Set(hits?.map(h => h.rel)).size, [hits])
  const move = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && q && !e.defaultPrevented) { e.preventDefault(); setQ(''); box.current?.querySelector('input')?.focus(); return }
    if (!q.trim() || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    const all = [...(list.current?.querySelectorAll<HTMLElement>('button') ?? [])], i = all.indexOf(document.activeElement as HTMLElement), next = i + (e.key === 'ArrowDown' ? 1 : -1)
    e.preventDefault(); if (next < 0) box.current?.querySelector('input')?.focus(); else all[next]?.focus()
  }
  return (
    <div className="cd-search" onKeyDown={move}>
      <div className="cd-pad" ref={box}>
        <div className="cd-searchbox">
          <TextField value={q} placeholder="Search in all files" aria-label="Search in all files" onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void run() }} />
          <span className="cd-inset">
            <IconButton label="Match upper and lower case" size="s" active={matchCase} onClick={() => setCase(!matchCase)}><CaseSensitive size={15} /></IconButton>
            <IconButton label="Search with a pattern (regular expression)" size="s" active={regex} onClick={() => setRegex(!regex)}><Regex size={14} /></IconButton>
            <IconButton label="Only search some files" size="s" active={filter} onClick={() => setFilter(!filter)}><Filter size={14} /></IconButton>
          </span>
        </div>
        {filter && <TextField value={include} autoFocus placeholder="*.ts or src/**" aria-label="Only in files matching" onChange={e => setInclude(e.target.value)} />}
        {q.trim() && <p className={cx('cd-sum', err && 'is-bad')} role="status">{busy ? <><Spinner size={12} /> Searching</> : err ?? (hits ? hits.length ? `${hits.length.toLocaleString()} ${hits.length === 1 ? 'match' : 'matches'} in ${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : 'Nothing found. Check the spelling or the filters.' : '')}</p>}
      </div>
      <div className={cx('cd-treebox', !!q.trim() && 'is-off')}>{children}</div>
      <div className={cx('cd-results', !q.trim() && 'is-off')} ref={list}>
        {groups.map(g => {
          const shut = closed.has(g.rel)
          return (
            <div key={g.rel} className="cd-group">
              <button type="button" className="cd-grouphead" aria-expanded={!shut} title={g.rel} onClick={() => setClosed(s => { const n = new Set(s); if (!n.delete(g.rel)) n.add(g.rel); return n })}>
                <span className={cx('cd-chev', !shut && 'is-open')}><ChevronRight size={13} /></span><span className="cd-ficon"><FileIcon name={g.rel} /></span><span className="cd-name">{L.base(g.rel)}</span><span className="cd-dir">{L.parent(g.rel)}</span><span className="cd-count">{g.hits.length}</span>
              </button>
              {!shut && g.hits.map((h, i) => { const [a, m, z] = L.hitParts(h); return (
                <button type="button" key={i} className="cd-hit" title={`Line ${h.line}`} onClick={() => useStore.getState().openFile(L.win(L.isAbs(h.path) ? h.path : L.join(root, h.rel)), h.line)}>
                  <span className="cd-hitline">{h.line}</span><span className="cd-hittext">{a}<mark>{m}</mark>{z}</span>
                </button>) })}
            </div>
          )
        })}
        {hits && hits.length > limit && <button type="button" className="cd-link cd-more" onClick={() => setLimit(limit + 1000)}>Show {Math.min(1000, hits.length - limit)} more</button>}
      </div>
    </div>
  )
}
