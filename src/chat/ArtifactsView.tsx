import './chat.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, MessageSquare, MoreHorizontal, Pencil, Pin, PinOff, Search, Shapes, Trash2 } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Artifact } from '../lib/types'
import { Button, confirm, cx, Empty, IconButton, Logo, Menu, prompt, Segmented, Spinner, SplitPane, TextField } from '../ui'
import ArtifactPanel, { saveArtifact } from './ArtifactPanel'
import { holdArtifacts, loadArtifacts, openArtifact, putArtifact, removeArtifact, useArtifacts } from './local'
import { ago } from './logic/parts'
import { KIND } from './MessageView'

type Filter = 'all' | Artifact['kind']
const svgSrc = (s: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(/<svg[^>]*\sxmlns\s*=/i.test(s) ? s : s.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"'))}`
function Card({ a, active }: { a: Artifact; active: boolean }) {
  const K = KIND[a.kind], g = useStore.getState().guard, sessions = useStore(s => s.sessions), from = sessions.find(s => s.id === a.sessionId)
  const patch = (p: Parameters<typeof api.artifactUpdate>[1]) => g(async () => putArtifact(await api.artifactUpdate(a.id, p)))
  const rename = async () => { const t = await prompt({ title: 'Rename artifact', label: 'Name', value: a.title, action: 'Rename' }); if (t) await patch({ title: t }) }
  const remove = async () => {
    if (!(await confirm({ title: 'Delete this artifact?', body: `"${a.title}" and its earlier versions are deleted for good. The chat it came from stays.`, action: 'Delete', danger: true }))) return
    await g(async () => { await api.artifactDelete(a.id); removeArtifact(a.id); if (useStore.getState().activeArtifact === a.id) openArtifact(null) })
  }
  return (
    <article className={cx('ch-card', active && 'is-active')}>
      <button type="button" className="ch-card-open" onClick={() => openArtifact(a.id)} aria-label={`Open ${a.title}`}>
        <div className="ch-card-pic" aria-hidden>{a.kind === 'svg' ? <img src={svgSrc(a.content)} alt="" loading="lazy" /> : <pre>{a.content.slice(0, 700)}</pre>}</div>
        <div className="ch-card-text"><b>{a.title}</b><small><K.Icon size={13} aria-hidden />{K.label}{a.version > 1 && ` · version ${a.version}`} · {ago(a.updatedAt)}</small></div>
      </button>
      <div className="ch-card-side">{a.brand && <Logo brand={a.brand} size={15} />}{a.pinned && <Pin size={13} aria-label="Pinned" />}
        <Menu align="end" label={`Actions for ${a.title}`} trigger={<IconButton size="s" label="More"><MoreHorizontal size={15} /></IconButton>} items={[
          { label: a.pinned ? 'Unpin' : 'Pin', icon: a.pinned ? <PinOff size={14} /> : <Pin size={14} />, onSelect: () => patch({ pinned: !a.pinned }) },
          { label: 'Rename', icon: <Pencil size={14} />, onSelect: rename }, { label: 'Save as file', icon: <Download size={14} />, onSelect: () => saveArtifact(a) },
          ...(from ? [{ label: 'Open chat', icon: <MessageSquare size={14} />, onSelect: () => void useStore.getState().openSession(a.sessionId) }] : []), 'sep', { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: remove }]} /></div>
    </article>
  )
}
export default function ArtifactsView() {
  const list = useArtifacts(s => s.list), all = useArtifacts(s => s.loaded['*']), active = useStore(s => s.activeArtifact), [q, setQ] = useState(''), [f, setF] = useState<Filter>('all'), [error, setError] = useState(''), [w, setW] = useState(520)
  const load = () => { setError(''); loadArtifacts(undefined, true).catch(e => setError(String(e instanceof Error ? e.message : e))) }
  useEffect(() => { const letGo = holdArtifacts(); load(); return letGo }, [])
  const kinds = useMemo(() => (Object.keys(KIND) as Artifact['kind'][]).filter(k => list.some(a => a.kind === k)), [list])
  const shown = useMemo(() => { const s = q.trim().toLowerCase(); return list.filter(a => (f === 'all' || a.kind === f) && (!s || a.title.toLowerCase().includes(s) || a.content.toLowerCase().includes(s))).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt) }, [list, q, f])
  const main = (
    <div className="ch-gallery"><div className="ch-gallery-in">
      <header><h1>Artifacts</h1><p className="ch-dim">Pages, drawings, diagrams, documents and longer code your AIs made.</p></header>
      {list.length > 0 && <div className="ch-gallery-bar"><TextField icon={<Search size={15} />} aria-label="Search artifacts" placeholder="Search" value={q} onChange={e => setQ(e.target.value)} />{kinds.length > 1 && <Segmented<Filter> label="Kind" value={f} onChange={setF} options={[{ value: 'all', label: 'All' }, ...kinds.map(k => ({ value: k, label: { html: 'Pages', svg: 'Drawings', mermaid: 'Diagrams', markdown: 'Documents', code: 'Code' }[k] }))]} />}</div>}
      {error ? <Empty icon={<Shapes size={20} />} title="Artifacts could not be loaded" body={error} action={<Button onClick={load}>Try again</Button>} />
        : !all && !list.length ? <div className="ch-center"><Spinner label="Loading" /></div>
        : !list.length ? <Empty icon={<Shapes size={20} />} title="Nothing here yet" body="Ask an AI for a web page, a drawing, a diagram or a document. The result is kept here, with every version." action={<Button variant="primary" onClick={() => useStore.getState().newSession('chat')}>Start a chat</Button>} />
        : !shown.length ? <Empty icon={<Search size={20} />} title="No match" body="Try another word or show all kinds." action={<Button onClick={() => { setQ(''); setF('all') }}>Clear filters</Button>} />
        : <div className="ch-grid">{shown.map(a => <Card key={a.id} a={a} active={a.id === active} />)}</div>}
    </div></div>
  )
  // Too narrow for both: the open artifact takes the whole space until it is closed.
  const box = useRef<HTMLDivElement>(null), [narrow, setNarrow] = useState(false)
  useEffect(() => { const ro = new ResizeObserver(e => setNarrow(e[0].contentRect.width < 760)); ro.observe(box.current!); return () => ro.disconnect() }, [])
  return <div ref={box} className="ch-fill"><SplitPane side="right" size={w} min={340} max={1200} onSize={setW}>{[active && narrow ? null : main, active ? <ArtifactPanel key={active} /> : null]}</SplitPane></div>
}
