import { Bot, Check, CircleAlert, Eye, MoreHorizontal, Orbit, PanelRight, PencilLine, Pin, PinOff, Trash2, UserRound } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Note, NoteMeta } from '../lib/types'
import { Button, confirm, Empty, IconButton, Menu, Segmented, Spinner } from '../ui'
import { ago, type Heading, merge3, outline, parseLink, resolveLink, titleProblem, toggleTask } from './notes'
import { renderNote } from './markdown'
import { same, useVaultUi } from './state'
const Editor = lazy(() => import('./Editor'))

type Status = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict'
export const AuthorMark = ({ by }: { by: 'you' | 'ai' }) => <span className={`vt-by is-${by}`}>{by === 'ai' ? <Bot size={13} aria-hidden /> : <UserRound size={13} aria-hidden />}{by === 'ai' ? 'Written by AI' : 'Written by you'}</span>
/** Rendered note; links, tags and checkboxes are handled by the caller. */
export function NoteBody({ text, notes, onLink, onTag, onToggle, headings, title }: { text: string; title?: string; notes: NoteMeta[]; onLink(target: string): void; onTag(tag: string): void; onToggle?(n: number): void; headings?: React.RefObject<HTMLDivElement | null> }) {
  const html = useMemo(() => renderNote(text, t => !!resolveLink(notes, t), !!onToggle, title), [text, notes, !!onToggle, title])
  const click = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement, a = el.closest('a')
    if (el instanceof HTMLInputElement && el.dataset.task && onToggle) { onToggle(Number(el.dataset.task)); return }
    if (!a) return
    e.preventDefault()
    if (a.dataset.note) onLink(a.dataset.note); else if (a.dataset.tag) onTag(a.dataset.tag)
    else if (/^https?:/i.test(a.getAttribute('href') ?? '')) { useStore.setState({ browserUrl: a.href }); useStore.getState().setView('browser') }
  }
  return <div ref={headings} className="vt-read selectable" onClick={click} dangerouslySetInnerHTML={{ __html: html }} />
}

export default function NotePane({ project, id, notes, onOpen, onTag, onChanged, onGone, onCreate }: { project: string; id: string; notes: NoteMeta[]; onOpen(id: string): void; onTag(tag: string): void; onChanged(): void; onGone(): void; onCreate(title: string): void }) {
  const ui = useVaultUi(), guard = useStore(s => s.guard), toast = useStore(s => s.toast)
  const [note, setNote] = useState<Note | null>(null), [text, setText] = useState(''), [status, setStatus] = useState<Status>('saved'), [error, setError] = useState(''), [theirs, setTheirs] = useState<string | null>(null), [title, setTitle] = useState(''), [line, setLine] = useState<{ n: number } | null>(null)
  const cur = useRef(''), base = useRef(''), saving = useRef<Promise<boolean> | null>(null), timer = useRef(0), clash = useRef(false), dead = useRef(false), body = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null)

  const put = (t: string) => { cur.current = t; setText(t) }
  /** Takes in what is on disk now. Returns false when it collides with unsaved typing. */
  const absorb = useCallback((disk: string) => {
    if (disk === base.current || disk === base.current + '\n') return true   // the file always ends with a line break
    const m = merge3(base.current, cur.current, disk)
    if (m === null) { clash.current = true; setTheirs(disk); setStatus('conflict'); return false }
    base.current = disk; if (m !== cur.current) put(m)
    return true
  }, [])
  const save = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current)
    if (dead.current || clash.current) return false
    if (saving.current) { await saving.current; return save() }
    if (cur.current === base.current) { setStatus('saved'); return true }
    const run = (async () => {
      setStatus('saving')
      try {
        // Read first: an AI may have written this note since it was opened.
        if (!absorb((await api.vaultRead(project, id)).text)) return false
        const sent = cur.current
        await api.vaultWrite(project, id, sent)
        base.current = sent; setStatus(cur.current === sent ? 'saved' : 'dirty'); setError('')
        return true
      } catch (e) { setStatus('error'); setError(e instanceof Error ? e.message : String(e)); return false }
    })()
    saving.current = run
    const ok = await run
    saving.current = null
    return ok
  }, [project, id, absorb])
  const change = (t: string) => { put(t); if (clash.current) return; setStatus('dirty'); clearTimeout(timer.current); timer.current = window.setTimeout(() => void save(), 700) }

  useEffect(() => {
    let live = true
    api.vaultRead(project, id).then(n => { if (!live) return; base.current = n.text; put(n.text); setNote(n); setTitle(n.title) }, e => { if (live) setError(e instanceof Error ? e.message : String(e)) })
    const off = events.vault(async e => {
      if (!same(e.project, project) || saving.current) return
      try { const n = await api.vaultRead(project, id); if (!live || saving.current) return; setNote(n); if (!clash.current) absorb(n.text) } catch { /* removed or renamed: the list refresh handles it */ }
    })
    return () => { live = false; void off.then(f => f()); void save() }
  }, [project, id, save, absorb])

  const rename = async () => {
    const t = title.trim(), old = note?.title ?? ''
    if (t === old) return setTitle(old)
    const bad = titleProblem(t); if (bad) { toast(bad, 'error'); return setTitle(old) }
    if (!(await save())) return setTitle(old)
    const m = await guard(() => api.vaultRename(project, id, t))
    if (!m) return setTitle(old)
    dead.current = true; onChanged(); onOpen(m.id)
  }
  const remove = async () => {
    if (!(await confirm({ title: `Delete "${note?.title}"?`, body: 'The AIs will no longer remember what it says. Notes that link to it keep the link, shown as not written yet. The file goes to the Recycle Bin.', action: 'Delete note', danger: true }))) return
    clearTimeout(timer.current); dead.current = true
    if ((await guard(async () => { await api.vaultDelete(project, id); return true }))) onGone(); else dead.current = false
  }
  const pin = async () => { if (!note) return; const p = !note.pinned; if (await guard(async () => { await api.vaultPin(project, id, p); return true })) { setNote({ ...note, pinned: p }); onChanged() } }
  const settle = async (t: string) => { base.current = theirs!; clash.current = false; setTheirs(null); put(t); setStatus('dirty'); await save() }
  const heads = useMemo(() => outline(text), [text])
  const follow = (inner: string) => { const t = parseLink(inner).target, n = resolveLink(notes, t); n ? onOpen(n.id) : onCreate(t) }
  const jump = (h: Heading, i: number) => { if (ui.mode === 'write') setLine({ n: h.line }); else { const el = body.current?.querySelectorAll('.vt-h')[i]; (el?.classList.contains('is-title') ? body.current!.parentElement! : el)?.scrollIntoView({ block: 'start', behavior: document.documentElement.dataset.motion === 'reduced' ? 'auto' : 'smooth' }) } }

  if (error && !note) return <Empty icon={<CircleAlert size={22} />} title="This note couldn't be opened" body={error} action={<Button onClick={onGone}>Back to the vault</Button>} />
  if (!note) return <div className="vt-wait"><Spinner size={18} label="Opening note" /></div>
  const back = note.backlinks
  return (
    <div className={`vt-note${ui.side ? ' has-side' : ''}`}>
      <section className="vt-main" aria-label={note.title}>
        <div className="vt-bar">
          <span className="vt-crumb">{note.folder || 'Vault'}</span>
          <span className={`vt-state is-${status}`} role="status">{status === 'saving' ? <><Spinner size={12} />Saving</> : status === 'dirty' ? 'Not saved yet' : status === 'error' ? <button type="button" title={error} onClick={() => void save()}><CircleAlert size={13} />Couldn't save. Try again</button> : status === 'conflict' ? <><CircleAlert size={13} />Needs your choice</> : <><Check size={13} />Saved</>}</span>
          <span className="vt-grow" />
          <Segmented label="Mode" value={ui.mode} onChange={mode => { if (mode === 'read') void save(); ui.set({ mode }) }} options={[{ value: 'read', label: 'Read', icon: <Eye size={13} /> }, { value: 'write', label: 'Write', icon: <PencilLine size={13} /> }]} />
          <IconButton label={note.pinned ? 'Unpin note' : 'Pin note'} active={note.pinned} onClick={() => void pin()}>{note.pinned ? <PinOff size={16} /> : <Pin size={16} />}</IconButton>
          <IconButton label="Show in graph" onClick={() => ui.set({ tab: 'graph', focus: id })}><Orbit size={16} /></IconButton>
          <IconButton label={ui.side ? 'Hide links and outline' : 'Show links and outline'} active={ui.side} onClick={() => ui.set({ side: !ui.side })}><PanelRight size={16} /></IconButton>
          <Menu label="Note actions" align="end" trigger={<IconButton label="More"><MoreHorizontal size={16} /></IconButton>} items={[{ label: 'Delete note', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove() }]} />
        </div>
        {theirs !== null && (
          <div className="vt-clash" role="alert">
            <div><strong>An AI changed the same lines while you were writing.</strong><p>Nothing is lost yet. Choose what to keep.</p></div>
            <div className="vt-clash-act"><Button size="s" onClick={() => void settle(cur.current)}>Keep mine</Button><Button size="s" onClick={() => void settle(theirs)}>Use the AI's</Button><Button size="s" variant="primary" onClick={() => void settle(`${cur.current.replace(/\s*$/, '')}\n\n## Also written by an AI\n\n${theirs.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')}`)}>Keep both</Button></div>
          </div>
        )}
        <div className="vt-scroll" ref={scroll}>
          <div className="vt-page">
            <input className="vt-title" value={title} aria-label="Note title" spellCheck={false} onChange={e => setTitle(e.target.value)} onBlur={() => void rename()} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setTitle(note.title); const el = e.currentTarget; requestAnimationFrame(() => el.blur()) } }} />
            <div className="vt-meta"><AuthorMark by={note.author} /><span>{ago(note.mtime)}</span>{note.tags.map(t => <button type="button" key={t} className="vt-chip" onClick={() => onTag(t)}>#{t}</button>)}</div>
            {ui.mode === 'write'
              ? <Suspense fallback={<div className="vt-wait"><Spinner /></div>}><Editor text={text} titles={() => notes.filter(n => n.id !== id)} onChange={change} onBlur={() => void save()} onFollow={follow} line={line} autoFocus /></Suspense>
              : text.trim() ? <NoteBody headings={body} title={note.title} text={text} notes={notes} onLink={follow} onTag={onTag} onToggle={n => { change(toggleTask(cur.current, n)); void save() }} /> : <button type="button" className="vt-blank" onClick={() => ui.set({ mode: 'write' })}>This note is empty. Start writing.</button>}
          </div>
        </div>
      </section>
      {ui.side && (
        <aside className="vt-side" aria-label="Links and outline">
          <h2 className="vt-h2">Linked from <span>{back.length}</span></h2>
          {back.length ? back.map((b, i) => <button type="button" key={`${b.id}${i}`} className="vt-back" onClick={() => onOpen(b.id)}><strong>{b.title}</strong><span>{b.context}</span></button>) : <p className="vt-none">No note links here yet. Type [[{note.title}]] in another note to connect them.</p>}
          <h2 className="vt-h2">Outline</h2>
          {heads.length ? <nav className="vt-outline">{heads.map((h, i) => <button type="button" key={i} style={{ paddingLeft: 8 + (h.level - 1) * 12 }} onClick={() => jump(h, i)}>{h.text}</button>)}</nav> : <p className="vt-none">Headings in the note show up here.</p>}
        </aside>
      )}
    </div>
  )
}
