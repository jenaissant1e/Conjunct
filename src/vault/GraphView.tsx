import { ArrowUpRight, List, Maximize2, Orbit, Plus, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Note, NoteMeta, VaultGraph } from '../lib/types'
import { Button, Empty, IconButton, Segmented, Select, Spinner, TextField } from '../ui'
import { applyFilter, type Filter, type GNode, type Group, groupsOf, MISSING_COLOR, neighbours, NO_FILTER, TAG_COLOR } from './graph'
import { resolveLink, score } from './notes'
import { AuthorMark, NoteBody } from './NotePane'
import { GraphScene } from './scene'
import { useVaultUi } from './state'

const motionOff = () => document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches
const name = (n: GNode) => (n.kind === 'tag' && !n.title.startsWith('#') ? `#${n.title}` : n.title)

type Dots = Map<string, Group>
/** A small star in the colour the note has in the galaxy. */
const Star = ({ n, of }: { n: GNode; of: Dots }) => <i className={`vt-star is-${n.kind}`} style={{ color: n.kind === 'tag' ? TAG_COLOR : n.kind === 'missing' ? MISSING_COLOR : of.get(n.id)?.color }} aria-hidden />

export default function GraphView({ project, notes, version, onOpen, onCreate, onTag }: { project: string; notes: NoteMeta[]; version: number; onOpen(id: string): void; onCreate(title: string): void; onTag(t: string): void }) {
  const ui = useVaultUi(), reduced = useStore(s => s.settings?.motion === 'reduced')
  const [full, setFull] = useState<VaultGraph | null>(null), [error, setError] = useState(''), [f, setF] = useState<Filter>(NO_FILTER), [sel, setSel] = useState<string | null>(null), [flat, setFlat] = useState(false), [gl, setGl] = useState(true)
  const host = useRef<HTMLDivElement>(null), scene = useRef<GraphScene | null>(null), open = useRef<(id: string) => void>(() => {}), panel = useRef<HTMLDivElement>(null)

  useEffect(() => { let live = true; api.vaultGraph(project).then(g => { if (live) { setFull(g); setError('') } }, e => { if (live) setError(e instanceof Error ? e.message : String(e)) }); return () => { live = false } }, [project, version])
  const shown = useMemo(() => (full ? applyFilter(full, f) : null), [full, f]), byId = useMemo(() => new Map((full?.nodes ?? []).map(n => [n.id, n])), [full])
  const kinds = useMemo(() => (shown ? groupsOf(shown) : { list: [], of: new Map() as Dots }), [shown])
  const node = sel ? byId.get(sel) ?? null : null, near = useMemo(() => (full ? neighbours(full) : new Map<string, Set<string>>()), [full])
  open.current = id => { const n = byId.get(id); if (!n) return; if (n.kind === 'note') onOpen(id); else if (n.kind === 'missing') onCreate(n.title); else onTag(n.title.replace(/^#/, '')) }

  const live = !flat && gl && !!full?.nodes.length
  useEffect(() => {
    if (!live || !host.current) return
    try { scene.current = new GraphScene(host.current, { select: setSel, open: id => open.current(id), fail: () => setGl(false) }) } catch { setGl(false); return }
    if (import.meta.env.DEV) (window as unknown as { __graph?: GraphScene }).__graph = scene.current
    return () => { scene.current?.dispose(); scene.current = null }
  }, [live, project])
  useEffect(() => { scene.current?.setReduced(reduced || motionOff()) }, [reduced, live, project])
  useEffect(() => { if (shown) scene.current?.setData(shown) }, [shown, live])
  useEffect(() => { scene.current?.setInset(node && host.current!.clientWidth > 720 ? (panel.current?.offsetWidth ?? 0) + 12 : 0); scene.current?.select(sel) }, [sel, live, !!node])
  useEffect(() => { if (ui.focus && full) { setSel(ui.focus); setF({ ...NO_FILTER, around: ui.focus, steps: 2 }); ui.set({ focus: null }) } }, [ui.focus, full])

  const folders = useMemo(() => [...new Set((full?.nodes ?? []).filter(n => n.kind === 'note' && n.folder).map(n => n.folder))].sort(), [full]), tags = useMemo(() => (full?.nodes ?? []).filter(n => n.kind === 'tag').sort((a, b) => b.degree - a.degree), [full])
  const count = (k: (n: GNode) => boolean) => (full?.nodes ?? []).filter(k).length
  const go = (id: string) => { const n = byId.get(id); if (n && shown && !shown.nodes.some(x => x.id === id)) setF(NO_FILTER); setSel(id) }
  const author = (who: 'you' | 'ai') => { const other = who === 'you' ? 'ai' : 'you'; setF({ ...f, author: f.author === '' ? other : '' }) }

  if (error) return <Empty icon={<Orbit size={22} />} title="The graph couldn't be loaded" body={error} />
  if (!full || !shown) return <div className="vt-wait"><Spinner size={18} label="Loading graph" /></div>
  if (!full.nodes.length) return <Empty icon={<Orbit size={22} />} title="Nothing to map yet" body="Write two notes and link them with [[ ]]. They show up here as points you can fly between." action={<Button variant="primary" icon={<Plus size={15} />} onClick={() => onCreate('')}>New note</Button>} />
  const filtered = f !== NO_FILTER && (f.folder || f.tag || f.author || !f.tags || !f.missing)
  return (
    <div className="vt-graph">
      {live ? <div className="vt-stage" ref={host} /> : <GraphList graph={shown} of={kinds.of} near={near} byId={byId} onPick={go} sel={sel} note={gl ? undefined : 'This PC can\'t draw the 3D view right now, so here are the same links as a list.'} />}
      <div className="vt-float">
        <Finder nodes={full.nodes} of={kinds.of} onPick={go} />
        {!!folders.length && <Select label="Folder" value={f.folder || '*'} onChange={v => setF({ ...f, folder: v === '*' ? '' : v })} options={[{ value: '*', label: 'All folders' }, ...folders.map(x => ({ value: x, label: x }))]} />}
        {!!tags.length && <Select label="Tag" value={f.tag || '*'} onChange={v => setF({ ...f, tag: v === '*' ? '' : v })} options={[{ value: '*', label: 'All tags' }, ...tags.map(t => ({ value: t.id, label: name(t), hint: `${t.degree} ${t.degree === 1 ? 'note' : 'notes'}` }))]} />}
        {f.around && <div className="vt-around"><span>Around <b>{byId.get(f.around)?.title ?? 'note'}</b></span><Segmented label="Steps away" value={String(f.steps)} onChange={v => setF({ ...f, steps: Number(v) })} options={['1', '2', '3'].map(v => ({ value: v, label: v }))} /><IconButton label="Show the whole graph" size="s" onClick={() => { setF({ ...f, around: null }); setSel(null); requestAnimationFrame(() => scene.current?.frame()) }}><X size={14} /></IconButton></div>}
        <span className="vt-grow" />
        {live && <IconButton label="Fit everything" onClick={() => { setSel(null); scene.current?.frame() }}><Maximize2 size={15} /></IconButton>}
        {gl && <IconButton label={flat ? 'Show in 3D' : 'Show as a list'} active={flat} onClick={() => setFlat(!flat)}>{flat ? <Orbit size={16} /> : <List size={16} />}</IconButton>}
      </div>
      {live && kinds.list.length > 1 && <div className="vt-kinds-map" role="group" aria-label="Kinds of notes">{kinds.list.map(g => <button key={g.key} type="button" onClick={() => { setSel(null); scene.current?.visit(g.key) }}><i className="vt-star" style={{ color: g.color }} /><span>{g.name}</span><em>{g.count}</em></button>)}</div>}
      <div className="vt-legend" role="group" aria-label="Show">
        <button type="button" aria-pressed={f.author !== 'ai'} onClick={() => author('you')}>Yours<em>{count(n => n.kind === 'note' && n.author === 'you')}</em></button>
        <button type="button" aria-pressed={f.author !== 'you'} onClick={() => author('ai')}>By AI<em>{count(n => n.kind === 'note' && n.author === 'ai')}</em></button>
        <button type="button" aria-pressed={f.tags} onClick={() => setF({ ...f, tags: !f.tags })}><i className="vt-star" style={{ color: TAG_COLOR }} />Tags<em>{tags.length}</em></button>
        <button type="button" aria-pressed={f.missing} onClick={() => setF({ ...f, missing: !f.missing })}><i className="vt-star is-missing" style={{ color: MISSING_COLOR }} />Not written yet<em>{count(n => n.kind === 'missing')}</em></button>
      </div>
      {!shown.nodes.length && <div className="vt-over"><p>Nothing matches these filters.</p><Button size="s" onClick={() => setF(NO_FILTER)}>Clear filters</Button></div>}
      {filtered && !!shown.nodes.length && <button type="button" className="vt-clear" onClick={() => setF({ ...NO_FILTER, around: f.around, steps: f.steps })}>{shown.nodes.length} of {full.nodes.length} shown. Clear filters</button>}
      {node && (
        <aside className="vt-peek" ref={panel} aria-label={name(node)} key={node.id}>
          <header><h2>{name(node)}</h2><IconButton label="Close preview" size="s" onClick={() => setSel(null)}><X size={15} /></IconButton></header>
          <Peek of={kinds.of} node={node} project={project} version={version} notes={notes} near={[...(near.get(node.id) ?? [])].map(i => byId.get(i)!).filter(Boolean)} onPick={go} onTag={onTag} onCreate={onCreate} />
          <footer>
            {node.kind === 'note' && <Button size="s" variant="primary" icon={<ArrowUpRight size={14} />} onClick={() => onOpen(node.id)}>Open note</Button>}
            {node.kind === 'missing' && <Button size="s" variant="primary" icon={<Plus size={14} />} onClick={() => onCreate(node.title)}>Write this note</Button>}
            {f.around !== node.id && node.degree > 0 && <Button size="s" icon={<Orbit size={14} />} onClick={() => setF({ ...NO_FILTER, around: node.id, steps: 1 })}>Only what's nearby</Button>}
          </footer>
        </aside>
      )}
    </div>
  )
}

function Peek({ of, node, project, version, notes, near, onPick, onTag, onCreate }: { of: Dots; node: GNode; project: string; version: number; notes: NoteMeta[]; near: GNode[]; onPick(id: string): void; onTag(t: string): void; onCreate(t: string): void }) {
  const [note, setNote] = useState<Note | null>(null), [error, setError] = useState('')
  useEffect(() => { if (node.kind !== 'note') return; let live = true; api.vaultRead(project, node.id).then(n => { if (live) setNote(n) }, e => { if (live) setError(e instanceof Error ? e.message : String(e)) }); return () => { live = false } }, [node.id, node.kind, project, version])
  return (
    <div className="vt-peek-body">
      {node.kind === 'note' ? note ? <><AuthorMark by={note.author} />{note.text.trim() ? <NoteBody title={note.title} text={note.text} notes={notes} onTag={onTag} onLink={t => { const n = resolveLink(notes, t); n ? onPick(n.id) : onCreate(t) }} /> : <p className="vt-none">This note is empty.</p>}</> : error ? <p className="vt-none">{error}</p> : <Spinner />
        : <p className="vt-none">{node.kind === 'missing' ? 'Some notes link here, but nobody has written it yet.' : `Used in ${near.length} ${near.length === 1 ? 'note' : 'notes'}.`}</p>}
      {!!near.length && <><h3 className="vt-h2">Connected <span>{near.length}</span></h3><div className="vt-near">{near.sort((a, b) => b.degree - a.degree).map(n => <button type="button" key={n.id} onClick={() => onPick(n.id)}><Star n={n} of={of} />{name(n)}</button>)}</div></>}
    </div>
  )
}

function Finder({ nodes, of, onPick }: { nodes: GNode[]; of: Dots; onPick(id: string): void }) {
  const [q, setQ] = useState(''), [i, setI] = useState(0), [open, setOpen] = useState(false)
  const hits = useMemo(() => (q.trim() ? nodes.map(n => ({ n, s: score(q, name(n)) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s || b.n.degree - a.n.degree).slice(0, 8).map(x => x.n) : []), [q, nodes])
  const pick = (n?: GNode) => { if (!n) return; onPick(n.id); setOpen(false); setQ('') }
  return (
    <div className="vt-find" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <TextField aria-label="Fly to a note" placeholder="Fly to a note" icon={<Search size={14} />} value={q} role="combobox" aria-expanded={open && !!hits.length} aria-controls="vt-finder" onFocus={() => setOpen(true)} onChange={e => { setQ(e.target.value); setI(0); setOpen(true) }}
        onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(i + 1, hits.length - 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)) } else if (e.key === 'Enter') pick(hits[i]); else if (e.key === 'Escape') { setQ(''); setOpen(false) } }} />
      {open && !!q.trim() && <div className="vt-found" id="vt-finder" role="listbox">{hits.map((n, k) => <div key={n.id} role="option" aria-selected={k === i} className={`ui-item${k === i ? ' is-hot' : ''}`} onPointerDown={e => { e.preventDefault(); pick(n) }} onPointerMove={() => k !== i && setI(k)}><Star n={n} of={of} /><span className="ui-item-label">{name(n)}</span></div>)}{!hits.length && <p className="vt-none">No match.</p>}</div>}
    </div>
  )
}

/** The same graph as text: used without WebGL, or by choice. */
function GraphList({ graph, of, near, byId, onPick, sel, note }: { graph: VaultGraph; of: Dots; near: Map<string, Set<string>>; byId: Map<string, GNode>; onPick(id: string): void; sel: string | null; note?: string }) {
  const rows = useMemo(() => graph.nodes.filter(n => n.kind !== 'tag').sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title)), [graph])
  return (
    <div className="vt-flat">{note && <p className="vt-flat-note">{note}</p>}
      <ul>{rows.map(n => <li key={n.id}><button type="button" className={sel === n.id ? 'is-on' : ''} onClick={() => onPick(n.id)}><Star n={n} of={of} /><strong>{n.title}</strong><span>{[...(near.get(n.id) ?? [])].map(i => byId.get(i)).filter(Boolean).map(x => name(x!)).join(', ') || 'No links'}</span><em>{n.degree}</em></button></li>)}</ul>
    </div>
  )
}
