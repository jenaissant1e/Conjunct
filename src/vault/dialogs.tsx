import { CornerDownLeft, FileText, Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { NoteMeta } from '../lib/types'
import { Button, Dialog, TextField } from '../ui'
import { ago, rank, resolveLink, TEMPLATES, titleProblem } from './notes'

export interface Draft { title: string; folder: string }
export function NewNote({ project, notes, draft, onClose, onDone }: { project: string; notes: NoteMeta[]; draft: Draft | null; onClose(): void; onDone(id: string): void }) {
  const [title, setTitle] = useState(''), [folder, setFolder] = useState(''), [kind, setKind] = useState(''), [busy, setBusy] = useState(false), [tried, setTried] = useState(false), guard = useStore(s => s.guard)
  useEffect(() => { if (draft) { setTitle(draft.title); setFolder(draft.folder); setKind(''); setTried(false) } }, [draft])
  const folders = useMemo(() => [...new Set(notes.map(n => n.folder).filter(Boolean))].sort(), [notes])
  const problem = titleProblem(title) ?? (notes.some(n => n.title.toLowerCase() === title.trim().toLowerCase()) ? 'There is already a note with this title.' : null)
  const pick = (id: string) => {
    const old = TEMPLATES.find(t => t.id === kind), t = TEMPLATES.find(x => x.id === id), d = new Date()
    if (!title.trim() || (old && title === old.title(d))) setTitle(t?.title(d) ?? '')
    if (!folder || folder === old?.folder) setFolder(t?.folder ?? draft?.folder ?? '')
    setKind(id)
  }
  const create = async () => {
    setTried(true); if (problem || busy) return
    setBusy(true)
    const n = await guard(() => api.vaultCreate(project, title.trim(), folder.trim().replace(/^[\\/]+|[\\/]+$/g, ''), TEMPLATES.find(t => t.id === kind)?.text(new Date()) ?? ''))
    setBusy(false); if (n) onDone(n.id)
  }
  return (
    <Dialog open={!!draft} onClose={onClose} title="New note" width={480} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void create()}>Create note</Button></>}>
      <div className="vt-new" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); void create() } }}>
        <TextField label="Title" autoFocus value={title} onChange={e => setTitle(e.target.value)} error={tried && problem ? problem : undefined} placeholder="What is this about?" />
        <div role="radiogroup" aria-label="Start from" className="vt-kinds">{[{ id: '', label: 'Blank', hint: 'An empty page' }, ...TEMPLATES].map(t => <button type="button" role="radio" aria-checked={kind === t.id} key={t.id} onClick={() => pick(t.id)}><strong>{t.label}</strong><span>{t.hint}</span></button>)}</div>
        <TextField label="Folder" value={folder} list="vt-folders" onChange={e => setFolder(e.target.value)} placeholder="Top of the vault" hint="Type a new name to make a folder." />
        <datalist id="vt-folders">{folders.map(f => <option key={f} value={f} />)}</datalist>
      </div>
    </Dialog>
  )
}

export function Switcher({ open, notes, onClose, onOpen, onCreate }: { open: boolean; notes: NoteMeta[]; onClose(): void; onOpen(id: string): void; onCreate(title: string): void }) {
  const [q, setQ] = useState(''), [i, setI] = useState(0), list = useRef<HTMLDivElement>(null)
  useEffect(() => { if (open) { setQ(''); setI(0) } }, [open])
  const hits = useMemo(() => (open ? rank(notes, q, 40) : []), [notes, q, open]), make = q.trim() && !resolveLink(notes, q), count = hits.length + (make ? 1 : 0)
  useEffect(() => { list.current?.children[i]?.scrollIntoView({ block: 'nearest' }) }, [i])
  const go = (n: number) => { if (n < hits.length) { onClose(); onOpen(hits[n].id) } else if (make) { onClose(); onCreate(q.trim()) } }
  return (
    <Dialog open={open} onClose={onClose} title="Find a note" width={560}>
      <TextField aria-label="Note title" autoFocus placeholder="Type part of a title" value={q} onChange={e => { setQ(e.target.value); setI(0) }} role="combobox" aria-expanded aria-controls="vt-switch" aria-activedescendant={count ? `vt-sw-${i}` : undefined}
        onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((i + 1) % Math.max(1, count)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setI((i - 1 + count) % Math.max(1, count)) } else if (e.key === 'Enter') { e.preventDefault(); go(i) } }} />
      <div className="vt-switch" id="vt-switch" role="listbox" aria-label="Notes" ref={list}>
        {hits.map((n, k) => <div key={n.id} id={`vt-sw-${k}`} role="option" aria-selected={k === i} className="ui-item vt-sw" onPointerMove={() => k !== i && setI(k)} onClick={() => go(k)}><FileText size={15} /><span className="ui-item-label">{n.title}</span><em>{n.folder || ago(n.mtime)}</em>{k === i && <CornerDownLeft size={13} />}</div>)}
        {make && <div id={`vt-sw-${hits.length}`} role="option" aria-selected={i === hits.length} className="ui-item vt-sw" onPointerMove={() => setI(hits.length)} onClick={() => go(hits.length)}><Plus size={15} /><span className="ui-item-label">Create "{q.trim()}"</span></div>}
        {!count && <p className="vt-none">This vault has no notes yet.</p>}
      </div>
    </Dialog>
  )
}
