import { Bot, ChevronRight, FileText, Folder as FolderIcon, Pin, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api'
import type { NoteMeta } from '../lib/types'
import { contextMenu, IconButton, TextField } from '../ui'
import { ago, type Folder, folderCount, tagCounts, tree } from './notes'

interface P { project: string; notes: NoteMeta[]; version: number; active: string | null; tag: string | null; onTag(t: string | null): void; onOpen(id: string): void; onPin(n: NoteMeta): void; onGraph(id: string): void; onDelete(n: NoteMeta): void; onNewIn(folder: string): void }
const closed = new Set<string>()
export default function Side(p: P) {
  const [q, setQ] = useState(''), [hits, setHits] = useState<NoteMeta[] | null>(null), [failed, setFailed] = useState(''), [, redraw] = useState(0), [allTags, setAllTags] = useState(false)
  useEffect(() => {
    if (!q.trim()) { setHits(null); setFailed(''); return }
    let live = true
    const t = setTimeout(() => api.vaultSearch(p.project, q.trim()).then(h => { if (live) { setHits(h); setFailed('') } }, e => { if (live) setFailed(e instanceof Error ? e.message : String(e)) }), 160)
    return () => { live = false; clearTimeout(t) }
  }, [q, p.project, p.version])
  const root = useMemo(() => tree(p.notes), [p.notes]), tags = useMemo(() => tagCounts(p.notes), [p.notes]), pinned = p.notes.filter(n => n.pinned)
  const menu = (e: React.MouseEvent, n: NoteMeta) => contextMenu(e, [{ label: 'Open', onSelect: () => p.onOpen(n.id) }, { label: n.pinned ? 'Unpin' : 'Pin', onSelect: () => p.onPin(n) }, { label: 'Show in graph', onSelect: () => p.onGraph(n.id) }, 'sep', { label: 'Delete', danger: true, onSelect: () => p.onDelete(n) }])
  const row = (n: NoteMeta, depth = 0, key = n.id) => (
    <button type="button" key={key} className={`vt-row${n.id === p.active ? ' is-on' : ''}`} aria-current={n.id === p.active || undefined} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => p.onOpen(n.id)} onContextMenu={e => menu(e, n)}>
      <FileText size={14} aria-hidden /><span>{n.title}</span>{n.author === 'ai' && <Bot size={13} className="vt-ai" aria-label="Written by AI" />}
    </button>
  )
  const folder = (f: Folder, depth: number): React.ReactNode => {
    const key = `${p.project}|${f.path}`, open = !closed.has(key)
    return (
      <div key={f.path}>
        <button type="button" className="vt-row is-folder" aria-expanded={open} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => { open ? closed.add(key) : closed.delete(key); redraw(n => n + 1) }} onContextMenu={e => contextMenu(e, [{ label: 'New note here', onSelect: () => p.onNewIn(f.path) }])}>
          <ChevronRight size={14} className="vt-chev" aria-hidden /><FolderIcon size={14} aria-hidden /><span>{f.name}</span><em>{folderCount(f)}</em>
        </button>
        {open && <>{f.folders.map(x => folder(x, depth + 1))}{f.notes.map(n => row(n, depth + 1))}</>}
      </div>
    )
  }
  const list = hits ?? (p.tag ? p.notes.filter(n => n.tags.some(t => t.toLowerCase() === p.tag!.toLowerCase())) : null)
  return (
    <div className="vt-nav">
      <div className="vt-nav-top"><TextField aria-label="Search notes" placeholder="Search notes" icon={<Search size={14} />} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setQ(''); if (e.key === 'Enter' && list?.[0]) p.onOpen(list[0].id) }} /></div>
      <div className="vt-nav-list">
        {failed && <p className="vt-none">{failed}</p>}
        {list ? (
          <>
            <div className="vt-sec"><h2 className="vt-h2">{hits ? `${list.length} found` : `#${p.tag}`}</h2>{!hits && <IconButton label="Clear tag" size="s" onClick={() => p.onTag(null)}><X size={14} /></IconButton>}</div>
            {list.map(n => <button type="button" key={n.id} className={`vt-hit${n.id === p.active ? ' is-on' : ''}`} onClick={() => p.onOpen(n.id)} onContextMenu={e => menu(e, n)}><strong>{n.title}</strong><span>{n.excerpt || 'Empty note'}</span><em>{ago(n.mtime)}{n.author === 'ai' ? ', by AI' : ''}</em></button>)}
            {!list.length && <p className="vt-none">{hits ? 'No note contains that. Try fewer words.' : 'No note has this tag any more.'}</p>}
          </>
        ) : (
          <>
            {!!pinned.length && <><h2 className="vt-h2"><Pin size={12} aria-hidden />Pinned</h2>{pinned.map(n => row(n, 0, `pin${n.id}`))}</>}
            <h2 className="vt-h2">Notes</h2>
            {root.folders.map(f => folder(f, 0))}{root.notes.map(n => row(n))}
            {!!tags.length && <><h2 className="vt-h2">Tags</h2><div className="vt-tags">{(allTags ? tags : tags.slice(0, 14)).map(t => <button type="button" key={t.tag} className="vt-chip" onClick={() => p.onTag(t.tag)}>#{t.tag}<em>{t.count}</em></button>)}{tags.length > 14 && <button type="button" className="vt-more" onClick={() => setAllTags(!allTags)}>{allTags ? 'Show fewer' : `${tags.length - 14} more`}</button>}</div></>}
          </>
        )}
      </div>
    </div>
  )
}
