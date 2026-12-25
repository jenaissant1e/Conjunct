import './vault.css'
import { BookOpenText, ChevronDown, CircleAlert, FileText, FolderOpen, Library, Orbit, PanelLeft, Plus, Search, UserRound } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { NoteMeta } from '../lib/types'
import { Button, confirm, Empty, IconButton, Kbd, layersOpen, Menu, Segmented, Spinner } from '../ui'
import { type Draft, NewNote, Switcher } from './dialogs'
import NotePane from './NotePane'
import { ago } from './notes'
import Side from './Side'
import { matchNote, useVault, useVaultUi } from './state'
const GraphView = lazy(() => import('./GraphView'))

export default function VaultView() {
  const ui = useVaultUi(), space = useStore(s => s.space), open = useStore(s => s.project), projects = useStore(s => s.projects), guard = useStore(s => s.guard)
  const project = ui.project ?? (space === 'chat' ? '' : open?.path ?? ''), { notes, info, error, refresh, version } = useVault(project)
  const [draft, setDraft] = useState<Draft | null>(null), [finding, setFinding] = useState(false), [tag, setTag] = useState<string | null>(null), [nav, setNav] = useState(true)
  const label = project ? projects.find(p => p.path === project)?.name ?? project.split(/[\\/]/).pop()! : 'Personal'
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'o' && !layersOpen()) { e.preventDefault(); setFinding(true) } }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [])
  useEffect(() => { // the links panel would cover the note in a small window
    const small = matchMedia('(max-width: 1100px)'), f = () => { if (small.matches) useVaultUi.getState().set({ side: false }) }
    small.addEventListener('change', f); return () => small.removeEventListener('change', f)
  }, [])
  const choose = (p: string) => { setTag(null); ui.set({ project: p, note: null, focus: null }); if (p && p !== open?.path) void useStore.getState().openProject(p) }
  const show = useCallback((id: string) => useVaultUi.getState().set({ note: id, tab: 'notes' }), [])
  const create = useCallback((title: string, folder = '') => setDraft({ title, folder }), [])
  const byTag = useCallback((t: string) => { setTag(t); setNav(true); useVaultUi.getState().set({ tab: 'notes' }) }, [])
  const pin = async (n: NoteMeta) => { if (await guard(async () => { await api.vaultPin(project, n.id, !n.pinned); return true })) void refresh() }
  const remove = async (n: NoteMeta) => {
    if (!(await confirm({ title: `Delete "${n.title}"?`, body: 'The AIs will no longer remember what it says. Notes that link to it keep the link, shown as not written yet. The file goes to the Recycle Bin.', action: 'Delete note', danger: true }))) return
    if (await guard(async () => { await api.vaultDelete(project, n.id); return true })) { if (note?.id === n.id) ui.set({ note: null }); void refresh() }
  }
  const note = notes && ui.note ? matchNote(notes, ui.note) : undefined
  return (
    <div className="vt">
      <header className="vt-head">
        {ui.tab === 'notes' && <IconButton label={nav ? 'Hide note list' : 'Show note list'} active={nav} onClick={() => setNav(!nav)}><PanelLeft size={16} /></IconButton>}
        <Menu label="Choose a vault" trigger={<button type="button" className="vt-pick">{project ? <FolderOpen size={15} /> : <UserRound size={15} />}<span>{label}</span><ChevronDown size={14} /></button>}
          items={[{ label: 'Personal', icon: <UserRound size={15} />, onSelect: () => choose('') }, ...(projects.length ? ['sep' as const] : []), ...projects.map(p => ({ label: p.name, icon: <FolderOpen size={15} />, onSelect: () => choose(p.path) })), ...(info ? ['sep' as const, { label: 'Show files in Explorer', icon: <Library size={15} />, onSelect: () => void guard(() => api.revealPath(info.path)) }] : [])]} />
        <span className="vt-count">{notes ? `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}, shared with every AI` : ''}</span>
        <span className="vt-grow" />
        <Segmented label="View" value={ui.tab} onChange={tab => ui.set({ tab })} options={[{ value: 'notes', label: 'Notes', icon: <FileText size={13} /> }, { value: 'graph', label: 'Galaxy', icon: <Orbit size={13} /> }]} />
        <Button variant="ghost" className="vt-findbtn" icon={<Search size={15} />} aria-label="Find a note" onClick={() => setFinding(true)}><span className="vt-wide">Find <Kbd>Ctrl+O</Kbd></span></Button>
        <Button icon={<Plus size={15} />} onClick={() => create('')}>New note</Button>
      </header>
      {error ? <Empty icon={<CircleAlert size={22} />} title="The vault couldn't be opened" body={error} action={<Button onClick={() => void refresh()}>Try again</Button>} />
        : !notes ? <div className="vt-wait"><Spinner size={18} label="Opening vault" /></div>
          : ui.tab === 'graph' ? <Suspense fallback={<div className="vt-wait"><Spinner size={18} label="Loading graph" /></div>}><GraphView key={project} project={project} notes={notes} version={version} onOpen={show} onCreate={create} onTag={byTag} /></Suspense>
            : !notes.length ? <Empty icon={<BookOpenText size={22} />} title={`${label} has no memory yet`} body="Notes you write here are read by every AI in this space, and the AIs add what they learn. Start with a decision or an idea." action={<Button variant="primary" icon={<Plus size={15} />} onClick={() => create('')}>Write the first note</Button>} />
              : (
                <div className={`vt-body${nav ? '' : ' no-nav'}`}>
                  {nav && <Side project={project} notes={notes} version={version} active={note?.id ?? null} tag={tag} onTag={setTag} onOpen={show} onPin={n => void pin(n)} onGraph={id => ui.set({ tab: 'graph', focus: id })} onDelete={n => void remove(n)} onNewIn={folder => create('', folder)} />}
                  {note ? <NotePane key={`${project}|${note.id}`} project={project} id={note.id} notes={notes} onOpen={show} onTag={byTag} onChanged={() => void refresh()} onGone={() => { ui.set({ note: null }); void refresh() }} onCreate={create} /> : <Start notes={notes} onOpen={show} />}
                </div>
              )}
      <NewNote project={project} notes={notes ?? []} draft={draft} onClose={() => setDraft(null)} onDone={id => { setDraft(null); ui.set({ mode: 'write' }); void refresh().then(() => show(id)) }} />
      <Switcher open={finding} notes={notes ?? []} onClose={() => setFinding(false)} onOpen={show} onCreate={create} />
    </div>
  )
}
function Start({ notes, onOpen }: { notes: NoteMeta[]; onOpen(id: string): void }) {
  const recent = [...notes].sort((a, b) => b.mtime - a.mtime).slice(0, 8)
  return (
    <div className="vt-start"><h2>Recently changed</h2>
      <div>{recent.map(n => <button type="button" key={n.id} onClick={() => onOpen(n.id)}><i className={`vt-dot is-${n.author}`} /><div><strong>{n.title}</strong><span>{n.excerpt || 'Empty note'}</span></div><em>{n.author === 'ai' ? 'AI, ' : ''}{ago(n.mtime)}</em></button>)}</div>
    </div>
  )
}
