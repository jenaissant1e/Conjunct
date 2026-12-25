import { useEffect, useRef, useState } from 'react'
import { FileDiff, Undo2 } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Checkpoint, GitFile } from '../lib/types'
import { Button, confirm } from '../ui'
import { review } from './commands'

const BACK: Record<GitFile['status'], string> = { added: 'will be removed', untracked: 'will be removed', deleted: 'comes back', modified: 'changes back', renamed: 'gets its old name', conflicted: 'changes back' }
/** What a finished reply changed in the project, with review, undo and the way back after an undo. */
export function ChangesCard({ cp, later, onDone }: { cp: Checkpoint; later: boolean; onDone: () => void }) {
  const [files, setFiles] = useState<GitFile[] | null>(null), [busy, setBusy] = useState(false), [safety, setSafety] = useState<Checkpoint | null>(null), [n, bump] = useState(0), box = useRef<HTMLDivElement>(null), g = useStore.getState().guard
  useEffect(() => {
    // Asked only when the card scrolls into view: a long session can have many of these.
    let on = true
    const io = new IntersectionObserver(e => { if (!e.some(x => x.isIntersecting)) return; io.disconnect(); api.checkpointChanges(cp.id).then(f => on && setFiles(f), () => on && setFiles([])) }, { rootMargin: '400px' })
    if (box.current) io.observe(box.current)
    return () => { on = false; io.disconnect() }
  }, [cp.id, n])
  const undo = async () => {
    setBusy(true); const now = await g(() => api.checkpointChanges(cp.id)); setBusy(false); if (!now) return
    if (!now.length) { setFiles([]); return useStore.getState().toast('These files are already as they were before.') }
    if (!(await confirm({ title: `Undo changes to ${now.length} ${now.length === 1 ? 'file' : 'files'}?`, action: 'Undo changes', danger: true, body: <>
      <p>These files go back to how they were before this reply{later ? ', which also undoes later changes' : ''}:</p>
      <ul className="ch-files">{now.map(f => <li key={f.path}><code>{f.rel}</code><span className="ch-dim">{BACK[f.status]}</span></li>)}</ul></> }))) return
    setBusy(true); const s = await g(() => api.checkpointRestore(cp.id)); setBusy(false)
    if (s) { setSafety(s); onDone(); useStore.getState().toast('Changes undone.', 'ok') }
  }
  const redo = async () => { setBusy(true); const s = await g(() => api.checkpointRestore(safety!.id)); setBusy(false); if (s) { setSafety(null); onDone(); bump(x => x + 1); useStore.getState().toast('Changes are back.', 'ok') } }
  if (safety) return <div className="ch-changes"><header><Undo2 size={15} aria-hidden /><b>Changes undone</b><span className="ch-grow" /><Button size="s" loading={busy} onClick={redo}>Put the changes back</Button></header></div>
  if (!files?.length) return <div ref={box} className="ch-changes-probe" />
  const add = files.reduce((t, f) => t + f.added, 0), del = files.reduce((t, f) => t + f.removed, 0)
  return (
    <section className="ch-changes" aria-label="Changed files">
      <header><FileDiff size={15} aria-hidden /><b>{files.length} {files.length === 1 ? 'file' : 'files'} changed</b><span className="ch-stat"><b className="is-add">+{add}</b><b className="is-del">-{del}</b></span><span className="ch-grow" />
        <Button size="s" variant="ghost" loading={busy} onClick={undo}>Undo</Button><Button size="s" onClick={() => review(cp.id)}>Review changes</Button></header>
      <ul>{files.slice(0, 5).map(f => <li key={f.path}>{f.status === 'deleted' ? <span title={f.rel}>{f.rel}<i> deleted</i></span> : <button type="button" title={`Open ${f.rel}`} onClick={() => useStore.getState().openFile(f.path)}>{f.rel}</button>}</li>)}{files.length > 5 && <li className="ch-dim">and {files.length - 5} more</li>}</ul>
    </section>
  )
}
