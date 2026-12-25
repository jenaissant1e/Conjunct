import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { Check, CheckCheck, FileQuestion, MessageSquareText, RefreshCw, TriangleAlert, Undo2 } from 'lucide-react'
import { useStore as useVanilla } from 'zustand'
import { api } from '../lib/api'
import type { Hunk } from '../lib/ipc'
import { Lru } from '../lib/lru'
import { SMALL_LISTS } from '../lib/limits'
import { useStore } from '../lib/store'
import type { Checkpoint } from '../lib/types'
import { Button, confirm, cx, Empty, IconButton, layersOpen, Segmented, Spinner } from '../ui'
import { Compare } from './DiffView'
import { dirtyPaths, onEdit, setText, unsavedText } from './docs'
import { FileIcon } from './FilesPanel'
import * as L from './lib'
import { changePrompt, keep, linesOf, onlyEndings, positions, type KeptList } from './review'
import { createReview, leftOf, type Deps, type Reviewing, type Row } from './reviewing'
import { ask, onFs, openTab, refreshGitSoon, save, saved } from './ws'

/** One recount per pause in typing, never one per key. */
const WAIT = 200
const owners = new Lru<string, string>('review owners', SMALL_LISTS)     // checkpoint -> session, so the tab still works after opening another session

/* ---------- buttons beside each change: absolutely placed, so both columns stay aligned ---------- */
interface Mark { pos: number; n: number; total: number; here: boolean }
type What = 'accept' | 'revert' | 'ask'
type Act = (n: number, what: What) => void
class Buttons extends WidgetType {
  constructor(readonly m: Mark, readonly act: Act) { super() }
  eq(o: Buttons) { return o.m.n === this.m.n && o.m.total === this.m.total && o.m.here === this.m.here && o.act === this.act }
  toDOM() {
    const box = document.createElement('span'); box.className = cx('cd-hunk', this.m.here && 'is-here'); box.contentEditable = 'false'
    const add = (label: string, what: What, name: string) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.setAttribute('aria-label', `${name}, change ${this.m.n + 1} of ${this.m.total}`); b.onmousedown = e => e.preventDefault(); b.onclick = () => this.act(this.m.n, what); box.append(b) }
    add('Accept', 'accept', 'Accept'); add('Revert', 'revert', 'Revert'); add('Ask', 'ask', 'Ask AI')
    return box
  }
  ignoreEvent() { return true }
}
const setMarks = StateEffect.define<{ marks: Mark[]; act: Act }>()
const markField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (v, tr) => { for (const e of tr.effects) if (e.is(setMarks)) return Decoration.set(e.value.marks.map(m => Decoration.widget({ widget: new Buttons(m, e.value.act), side: 1 }).range(m.pos)), true); return v },
  provide: f => EditorView.decorations.from(f),
})

const say = (t: string, k?: 'info' | 'ok' | 'error') => useStore.getState().toast(t, k)
const attempt = (fn: () => Promise<unknown>) => fn().then(() => refreshGitSoon(), (e: unknown) => say(e instanceof Error ? e.message : String(e), 'error'))
/** Everything the review logic needs, for one checkpoint and the folder it belongs to. */
function depsFor(id: string, root: string): Deps {
  const key = (rel: string) => `${id}\0${rel}`, list = () => saved<KeptList>('accepted', []), pathOf = (rel: string) => L.win(L.join(root, rel)), inRoot = (p: string) => L.norm(p).startsWith(L.norm(root) + '/')
  return {
    changes: () => api.checkpointChanges(id), diff: rel => api.checkpointDiff(id, rel),
    pathOf: f => (f.path && L.isAbs(f.path) ? f.path : pathOf(f.rel)), unsaved: unsavedText, dirty: () => (root ? dirtyPaths().filter(inRoot).map(p => L.rel(root, p)) : []), edit: setText,
    write: (path, text, mtime) => api.fsWrite(path, text, mtime, true), restore: rels => api.checkpointRestoreFiles(id, rels),
    compute: api.diffCompute, apply: api.diffApply,
    kept: {
      get: rel => list().find(([k]) => k === key(rel))?.[1],
      set: (rel, k) => { if (!save('accepted', keep(list(), key(rel), k))) throw new Error('There is no room left to remember what you accepted.') },
      rels: () => list().filter(([k, v]) => k.startsWith(`${id}\0`) && 'text' in v).map(([k]) => k.slice(id.length + 1)),
    },
  }
}

export default function ReviewChanges({ checkpointId, onClose }: { checkpointId: string; onClose(): void }) {
  const [points, setPoints] = useState<Checkpoint[] | null>(null), [scope, setScope] = useState<'reply' | 'session'>('reply'), session = useStore(s => s.session)
  if (!owners.has(checkpointId) && session) owners.set(checkpointId, session.id)
  const owner = owners.get(checkpointId), root = useStore(s => { const m = s.sessions.find(x => x.id === owner); return m?.worktree?.path ?? m?.project ?? '' })
  const sorted = useMemo(() => [...(points ?? [])].sort((a, b) => a.createdAt - b.createdAt), [points]), oldest = sorted[0]?.id ?? checkpointId, own = sorted.find(p => p.id === checkpointId)
  const id = scope === 'session' ? oldest : checkpointId, later = !!own && sorted.some(p => p.createdAt > own.createdAt && p.messageId !== own.messageId)
  const review = useMemo(() => createReview(depsFor(id, root)), [id, root])
  useEffect(() => { if (!owner) return; let on = true; api.checkpointList(owner).then(l => { if (on) setPoints(l) }, () => { if (on) setPoints([]) }); return () => { on = false } }, [owner, checkpointId])
  const scopes = <Segmented label="Which changes" value={scope} onChange={setScope} options={[{ value: 'reply', label: later ? 'Since this reply' : 'This reply' }, { value: 'session', label: 'Whole session' }]} />
  return <Screen key={`${id}\0${root}`} review={review} scopes={scopes} onClose={onClose} />
}

function Screen({ review, scopes, onClose }: { review: Reviewing; scopes: React.ReactNode; onClose(): void }) {
  const { rows, error, sel, open, busy } = useVanilla(review.store), [at, setAt] = useState(0), box = useRef<HTMLDivElement>(null), [view, setView] = useState<EditorView | null>(null), landing = useRef<'first' | 'last' | null>(null)
  useEffect(() => {
    box.current?.focus({ preventScroll: true }); void review.list()
    // Saving, typing and other programs all end up here; one recount follows when it has been quiet for a moment.
    const hit = new Set<string>(); let t: ReturnType<typeof setTimeout> | undefined, all = false, disk = false
    const soon = () => { clearTimeout(t); t = setTimeout(() => {
      const paths = [...hit], any = all, was = disk; hit.clear(); all = disk = false
      const known = review.store.getState().rows, one = !was && paths.length === 1 ? known?.find(r => L.norm(r.path) === paths[0]) : undefined
      if (one) void review.refresh(one.rel); else void review.list(any ? undefined : p => { const n = L.norm(p); return paths.some(h => n === h || n.startsWith(h + '/')) })
    }, WAIT) }
    const offFs = onFs(paths => { disk = true; if (paths.length) for (const p of paths) hit.add(L.norm(p)); else all = true; soon() }), offEdit = onEdit(p => { hit.add(L.norm(p)); soon() })
    return () => { clearTimeout(t); offFs(); offEdit() }
  }, [review])

  const hunks = open?.hunks ?? NO_HUNKS, row = rows?.find(r => r.rel === sel), i = rows ? rows.findIndex(r => r.rel === sel) : -1, left = leftOf(rows), reading = !!rows?.some(r => r.left === null), todo = rows?.filter(r => r.left) ?? []
  const texts = useMemo(() => { if (!open) return null; const old = L.decode(open.base).text, now = L.decode(open.cur).text; return { old, now, marks: positions(old, now, open.hunks) } }, [open?.base, open?.cur, open?.hunks])
  useEffect(() => { setAt(landing.current === 'last' ? Math.max(0, hunks.length - 1) : 0); landing.current = null }, [open?.rel])
  const here = Math.min(at, Math.max(0, hunks.length - 1))

  const nextFile = (d: 1 | -1) => { for (let n = i + d; rows && n >= 0 && n < rows.length; n += d) if (rows[n].left) { landing.current = d > 0 ? 'first' : 'last'; review.select(rows[n].rel); return true } return false }
  const show = (n: number) => { setAt(n); const m = texts?.marks[n]; if (view && m) view.dispatch({ effects: EditorView.scrollIntoView(Math.min(m.fromB, view.state.doc.length), { y: 'center' }) }) }
  const step = (d: 1 | -1) => { if (hunks[here + d]) show(here + d); else if (!nextFile(d)) say(d > 0 ? 'That was the last change.' : 'This is the first change.') }
  const act = (n: number, what: What) => {
    const h = hunks[n]; if (!h || !open) return; setAt(n)
    if (what === 'ask') ask(changePrompt(open.rel, open.base, open.cur, linesOf(h)))
    else void attempt(() => (what === 'accept' ? review.accept(h) : review.revert(h)))
  }
  const revertFiles = async (l: Row[]) => {
    if (!l.length || (l.length > 1 && !(await confirm({ title: `Revert ${left} changes in ${l.length} files?`, body: 'The files go back to the last version you accepted, or to how they were before the AI started. That includes what you changed in them since. A safety copy of the files is made first.', action: 'Revert all', danger: true })))) return
    await attempt(() => review.revertFiles(l.map(r => r.rel)))
  }
  // Editor buttons and keys always call the newest version of these.
  const acts = useRef({ act, step, here }); acts.current = { act, step, here }
  const press = useCallback<Act>((n, what) => acts.current.act(n, what), [])
  useEffect(() => {
    if (!view || !texts) return
    const doc = view.state.doc, marks = texts.marks.map((m, n) => ({ pos: doc.lineAt(Math.min(m.fromB, doc.length)).to, n, total: texts.marks.length, here: n === here }))
    view.dispatch({ effects: setMarks.of({ marks, act: press }) })
  }, [view, texts, here, press])
  useEffect(() => { if (here && view) show(here) }, [view, open?.rel])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (layersOpen() || (e.target instanceof Element && e.target.closest('.pn-main, .pn-bar, .cd-side, .cd-terminal, .sh-side, input, textarea'))) return
      const go = (f: () => void) => { e.preventDefault(); e.stopPropagation(); f() }, { act, step, here } = acts.current
      if (e.key === 'F7') go(() => step(e.shiftKey ? -1 : 1))
      else if (e.altKey && !e.ctrlKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) go(() => step(e.key === 'ArrowDown' ? 1 : -1))
      else if (e.ctrlKey && e.key === 'Enter') go(() => act(here, 'accept')); else if (e.ctrlKey && e.key === 'Backspace') go(() => act(here, 'revert'))
    }
    addEventListener('keydown', key, true); return () => removeEventListener('keydown', key, true)
  }, [])

  const head = (
    <header className="cd-revhead">
      {scopes}
      {rows && <span className={cx('cd-badge', !left && !reading && 'is-clean')} role="status" aria-label={reading ? 'Counting the changes' : `${left} changes left`}>{reading ? <Spinner size={11} /> : left}</span>}
      <span className="cd-grow" />
      <Button size="s" variant="ghost" icon={<Undo2 size={13} />} disabled={!todo.length || busy || reading} onClick={() => void revertFiles(todo)}>Revert all</Button>
      <Button size="s" icon={<CheckCheck size={14} />} disabled={busy || reading || !rows} onClick={() => (todo.length ? void attempt(() => review.acceptFiles(todo.map(r => r.rel))) : onClose())}>{rows && !todo.length ? 'Finish' : 'Accept all'}</Button>
    </header>
  )
  const page = (body: React.ReactNode) => <div className="cd-review" ref={box} tabIndex={-1}>{head}{body}</div>
  if (error) return page(<Empty icon={<FileQuestion size={20} />} title="The changes could not be read" body={error} action={<Button icon={<RefreshCw size={13} />} onClick={() => void review.list()}>Try again</Button>} />)
  if (!rows) return page(<div className="cd-center cd-late"><Spinner label="Reading changes" /></div>)
  if (!rows.length) return page(<Empty icon={<Check size={20} />} title="Nothing to review" body="The files are the same as before the AI started." action={<Button onClick={onClose}>Close</Button>} />)
  return page(
    <div className="cd-revbody">
      <nav className="cd-revfiles" aria-label="Changed files" onKeyDown={e => { const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0, l = [...e.currentTarget.querySelectorAll<HTMLElement>('.cd-changemain')], n = l.findIndex(x => x === document.activeElement); if (d && !e.altKey && n >= 0) { e.preventDefault(); l[n + d]?.focus() } }}>
        {rows.map(f => { const st = L.STATUS[f.status], ok = f.left === 0 && !f.error; return (
          <div key={f.rel} className={cx('cd-change', f.rel === sel && 'is-sel', ok && 'is-done', f.error ? 'is-bad' : f.status === 'modified' || f.status === 'renamed' ? 'is-mod' : f.status === 'deleted' || f.status === 'conflicted' ? 'is-bad' : 'is-new')}>
            <button type="button" className="cd-tick" data-on={ok} disabled={ok || !f.left || busy} aria-label={ok ? `${f.rel}: nothing left` : `Accept ${f.rel}`} title={ok ? 'Nothing left to review' : 'Accept this file'} onClick={() => void attempt(() => review.acceptFiles([f.rel]))}>{ok && <Check size={11} strokeWidth={3} />}{f.error && <TriangleAlert size={11} />}</button>
            <button type="button" className="cd-changemain" aria-current={f.rel === sel || undefined} title={`${f.path}\n${f.error ?? st.label}`} onClick={() => review.select(f.rel)}>
              <span className="cd-ficon"><FileIcon name={f.rel} /></span><span className="cd-name">{L.base(f.rel)}</span><span className="cd-dir">{f.error ?? L.parent(f.rel)}</span>{!!f.left && <span className="cd-count" aria-label={`${f.left} left`}>{f.left}</span>}<span className="cd-stat" aria-label={st.label}>{st.letter}</span>
            </button>
          </div>) })}
      </nav>
      {row && <section className="cd-revfile" aria-label={row.rel}>
        <div className="cd-revname"><span className="cd-ficon"><FileIcon name={row.rel} /></span><span className="cd-name" title={row.path}>{row.rel}</span><span className="cd-dir">{L.STATUS[row.status].label}</span><span className="cd-grow" />
          {row.status !== 'deleted' && <Button size="s" variant="ghost" onClick={() => openTab(row.path)}>Open file</Button>}
          <Button size="s" variant="ghost" icon={<Undo2 size={13} />} disabled={busy || !row.left} onClick={() => void revertFiles([row])}>Revert file</Button>
          <Button size="s" icon={<Check size={13} />} disabled={busy || !row.left} onClick={() => void attempt(() => review.acceptFiles([row.rel]))}>Accept file</Button></div>
        {row.error ? <Empty icon={<FileQuestion size={20} />} title="This file could not be compared" body={`${row.path}: ${row.error}`} action={<Button onClick={() => void review.refresh(row.rel)}>Try again</Button>} />
          : !open || !texts || row.left === null ? <div className="cd-center cd-late"><Spinner label="Reading the file" /></div>
          : row.left === 0 ? <Empty icon={<Check size={20} />} title="Nothing left to review" body="This file is the same as the version you accepted." />
          : row.opaque ? <Empty icon={<FileQuestion size={20} />} title={open.binary ? 'This is not a text file' : open.cur ? 'Only the name changed' : 'This file is empty'} body="Accept or revert the file with the buttons above." />
          : <Compare name={row.rel} oldText={texts.old} newText={texts.now} marks={texts.marks} extra={markField} onView={setView} onJump={step} tools={<>
              <span className="cd-dir cd-of">Change {here + 1} of {hunks.length}{hunks[here] && onlyEndings(hunks[here]) && ', only the line endings'}</span>
              <IconButton label="Ask AI about this change" size="s" disabled={!hunks.length} onClick={() => act(here, 'ask')}><MessageSquareText size={14} /></IconButton>
              <IconButton label="Revert this change (Ctrl+Backspace)" size="s" disabled={!hunks.length || busy} onClick={() => act(here, 'revert')}><Undo2 size={14} /></IconButton>
              <IconButton label="Accept this change (Ctrl+Enter)" size="s" disabled={!hunks.length || busy} onClick={() => act(here, 'accept')}><Check size={14} /></IconButton></>} />}
      </section>}
    </div>
  )
}
const NO_HUNKS: Hunk[] = []
