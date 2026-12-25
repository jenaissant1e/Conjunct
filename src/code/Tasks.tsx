import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, GripVertical, MessageSquareText, Plus, Trash2 } from 'lucide-react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Task } from '../lib/types'
import { contextMenu, cx, IconButton, Spinner } from '../ui'
import * as L from './lib'
import { ask } from './ws'

/** The project's task list. `wide` puts the columns side by side; otherwise the columns stack. */
export default function Tasks({ wide = false }: { wide?: boolean }) {
  const project = useStore(s => s.project!.path), [tasks, setTasks] = useState<Task[] | null>(null), [err, setErr] = useState(''), [adding, setAdding] = useState<L.Column | null>(null), [editing, setEditing] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ id: string; col: L.Column; index: number } | null>(null), board = useRef<HTMLDivElement>(null), pending = useRef(0), now = useRef(tasks); now.current = tasks
  const load = () => { if (pending.current) return; api.tasksGet(project).then(t => { if (!pending.current) { setTasks(t); setErr('') } }, e => setErr(String(e?.message ?? e))) }
  useEffect(() => {
    let on = true, off: (() => void) | undefined; setTasks(null); load()
    const local = () => load(); addEventListener('vc-code-tasks', local)
    void events.vault(e => { if (L.norm(e.project) === L.norm(project)) load() }).then(u => (on ? (off = u) : u()))
    return () => { on = false; off?.(); removeEventListener('vc-code-tasks', local) }
  }, [project])
  const put = async (next: Task[]) => {
    const before = now.current; if (next === before) return
    now.current = next; setTasks(next); pending.current++
    try { await api.tasksSet(project, next) } catch (e) { setTasks(before); useStore.getState().toast(e instanceof Error ? e.message : String(e), 'error') }
    finally { pending.current--; dispatchEvent(new Event('vc-code-tasks')) }
  }
  const focus = (id: string) => requestAnimationFrame(() => board.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)?.focus())
  const nudge = (id: string, d: 'up' | 'down' | 'left' | 'right') => { if (tasks) { void put(L.nudgeTask(tasks, id, d)); focus(id) } }
  const remove = (t: Task) => void put(tasks!.filter(x => x.id !== t.id))
  const doIt = (t: Task) => { ask(`Do this task: ${t.text}`); if (t.status === 'todo') void put(L.moveTask(tasks!, t.id, 'doing')) }

  // Pointer based: the desktop window takes over HTML drag and drop for files.
  const start = (e: React.PointerEvent<HTMLElement>, t: Task) => {
    if (e.button || (e.target as Element).closest('button,textarea')) return
    const card = e.currentTarget, x0 = e.clientX, y0 = e.clientY; let live = false, spot: { col: L.Column; index: number } | null = null
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0
      if (!live) { if (Math.hypot(dx, dy) < 6) return; live = true; card.setPointerCapture(ev.pointerId); card.classList.add('is-drag') }
      card.style.transform = `translate(${dx}px, ${dy}px) rotate(1deg)`
      const cols = [...(board.current?.querySelectorAll<HTMLElement>('[data-col]') ?? [])], col = cols.find(c => { const r = c.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom })
      if (!col) { spot = null; setDrag(null); return }
      const cards = [...col.querySelectorAll<HTMLElement>('[data-task]')].filter(c => c !== card), index = cards.filter(c => { const r = c.getBoundingClientRect(); return ev.clientY > r.top + r.height / 2 }).length
      if (spot?.col !== col.dataset.col || spot?.index !== index) { spot = { col: col.dataset.col as L.Column, index }; setDrag({ id: t.id, ...spot }) }
    }
    const end = (drop: boolean) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', stop); removeEventListener('keydown', esc, true)
      card.style.transform = ''; card.classList.remove('is-drag'); setDrag(null)
      if (drop && live && spot) void put(L.moveTask(now.current ?? [], t.id, spot.col, spot.index))
    }
    const up = () => end(true), stop = () => end(false), esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && live) { ev.preventDefault(); ev.stopImmediatePropagation(); end(false) } }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', stop); addEventListener('keydown', esc, true)
  }
  if (err && !tasks) return <p className="cd-note is-bad">{err} <button type="button" className="cd-link" onClick={load}>Try again</button></p>
  if (!tasks) return <p className="cd-note"><Spinner size={14} /> Reading tasks</p>
  return (
    <div className={cx('cd-tasks', wide && 'is-wide')} ref={board}>
      <div className="cd-cols">
        {L.COLUMNS.map((c, ci) => {
          const items = tasks.filter(t => t.status === c.id)
          let seen = 0
          const line = (i: number) => drag?.col === c.id && drag.index === i && <div className="cd-dropline" />
          return (
            <section key={c.id} data-col={c.id} className={cx('cd-col', drag?.col === c.id && 'is-over')} aria-label={c.label}>
              <header><h3>{c.label}</h3><span className="cd-count">{items.length}</span><span className="cd-grow" /><IconButton label={`Add to ${c.label}`} size="s" onClick={() => setAdding(c.id)}><Plus size={14} /></IconButton></header>
              {adding === c.id && <TaskBox value="" onDone={text => { if (text) void put([{ id: crypto.randomUUID(), text, status: c.id, createdAt: Date.now() }, ...tasks]) ; setAdding(null) }} />}
              {items.map(t => {
                const i = t.id === drag?.id ? -1 : seen++
                if (editing === t.id) return <TaskBox key={t.id} value={t.text} onDone={text => { if (text && text !== t.text) void put(tasks.map(x => (x.id === t.id ? { ...x, text } : x))); setEditing(null); focus(t.id) }} />
                return (
                  <div key={t.id} className="cd-taskwrap">
                    {i >= 0 && line(i)}
                    <article data-task={t.id} tabIndex={0} className={cx('cd-task', t.status === 'done' && 'is-done')} aria-label={`${t.text}. ${c.label}. Alt and arrow keys move it, Enter edits.`} onPointerDown={e => start(e, t)} onDoubleClick={() => setEditing(t.id)}
                      onContextMenu={e => contextMenu(e, [{ label: 'Ask AI to do this', onSelect: () => doIt(t) }, { label: 'Edit', onSelect: () => setEditing(t.id) }, 'sep', ...L.COLUMNS.filter(x => x.id !== t.status).map(x => ({ label: `Move to ${x.label}`, onSelect: () => void put(L.moveTask(tasks, t.id, x.id, 0)) })), 'sep', { label: 'Delete', danger: true, onSelect: () => remove(t) }])}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget) return
                        const d = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' } as const)[e.key as 'ArrowUp']
                        if (d && e.altKey) { e.preventDefault(); nudge(t.id, d) }
                        else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); setEditing(t.id) } else if (e.key === 'Delete') { e.preventDefault(); remove(t) }
                        else if (d === 'up' || d === 'down') { const all = [...(board.current?.querySelectorAll<HTMLElement>('[data-task]') ?? [])]; e.preventDefault(); all[all.indexOf(e.currentTarget) + (d === 'up' ? -1 : 1)]?.focus() }
                      }}>
                      <GripVertical size={13} className="cd-grip" aria-hidden /><p>{t.text}</p>
                      <footer>
                        {t.status !== 'done' && <button type="button" className="cd-link" onClick={() => doIt(t)}><MessageSquareText size={12} />Ask AI to do this</button>}<span className="cd-grow" />
                        {ci > 0 && <IconButton label={`Move to ${L.COLUMNS[ci - 1].label}`} size="s" onClick={() => nudge(t.id, 'left')}><ArrowLeft size={13} /></IconButton>}
                        {ci < 2 && <IconButton label={`Move to ${L.COLUMNS[ci + 1].label}`} size="s" onClick={() => nudge(t.id, 'right')}><ArrowRight size={13} /></IconButton>}
                        <IconButton label="Delete task" size="s" onClick={() => remove(t)}><Trash2 size={13} /></IconButton>
                      </footer>
                    </article>
                  </div>
                )
              })}
              {drag?.col === c.id && drag.index >= seen && <div className="cd-dropline" />}
              {!items.length && adding !== c.id && <button type="button" className="cd-colempty" onClick={() => setAdding(c.id)}>{c.id === 'todo' ? 'Add the first thing to do' : c.id === 'doing' ? 'Nothing in progress' : 'Nothing finished yet'}</button>}
            </section>
          )
        })}
      </div>
    </div>
  )
}
function TaskBox({ value, onDone }: { value: string; onDone: (text: string) => void }) {
  const [v, setV] = useState(value), done = useRef(false), end = (t: string) => { if (!done.current) { done.current = true; onDone(t.trim()) } }
  return <textarea className="cd-taskbox" autoFocus rows={2} value={v} placeholder="What needs doing?" aria-label="Task" onFocus={e => e.target.setSelectionRange(v.length, v.length)} onChange={e => setV(e.target.value)} onBlur={() => end(v)}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); end(v) } if (e.key === 'Escape') { e.preventDefault(); end('') } }} />
}
