import { useEffect, useRef, useState } from 'react'
import { Change, goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from '@codemirror/merge'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { ArrowDown, ArrowUp, Columns2, FileCode2, Minus, Plus, Rows2 } from 'lucide-react'
import { api } from '../lib/api'
import { Button, cx, Empty, IconButton, Spinner } from '../ui'
import { appearance, languageFor } from './docs'
import * as L from './lib'
import type { positions } from './review'
import { gitDo, openTab, save, saved, useRoot, useWs } from './ws'

const readOnly: Extension = [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: '0' })]
/** Old and new text side by side, or inline when there is little room. */
const NONE: Extension = []
export function Compare({ name, oldText, newText, tools, marks, extra = NONE, onView, onJump }: { name: string; oldText: string; newText: string; tools?: React.ReactNode; marks?: ReturnType<typeof positions>; extra?: Extension; onView?: (v: EditorView | null) => void; onJump?: (d: 1 | -1) => void }) {
  const box = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), main = useRef<EditorView | null>(null), [narrow, setNarrow] = useState<boolean | null>(null), [pick, setPick] = useState(() => saved<'split' | 'inline'>('diff', 'split'))
  const split = pick === 'split' && !narrow, big = oldText.length + newText.length > 3_000_000, place = useRef({ name: '', top: 0 })
  useEffect(() => { const el = box.current; if (!el) return; const f = () => setNarrow(el.clientWidth < 640); f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect() }, [])
  useEffect(() => {
    const parent = host.current; if (!parent || big || narrow === null) return
    let gone = false, settled = false, kill = () => {}, box: HTMLElement | null = null
    void languageFor(name).then(({ ext }) => {
      if (gone) return
      const shared = [appearance, ext, readOnly, onView ? EditorView.lineWrapping : []], collapseUnchanged = { margin: 3, minSize: 6 }, diffConfig = marks ? { override: () => marks.map(c => new Change(c.fromA, c.toA, c.fromB, c.toB)) } : { scanLimit: 1000, timeout: 400 }
      if (split) { const v = new MergeView({ parent, a: { doc: oldText, extensions: shared }, b: { doc: newText, extensions: [shared, extra] }, collapseUnchanged, diffConfig, gutter: true }); main.current = v.b; box = v.dom; onView?.(v.b); kill = () => v.destroy() }
      else { const v = new EditorView({ parent, doc: newText, extensions: [shared, extra, unifiedMergeView({ original: oldText, mergeControls: false, collapseUnchanged, diffConfig })] }); main.current = v; box = v.scrollDOM; onView?.(v); kill = () => v.destroy() }
      // The same file with new text stays where it was scrolled to. The heights are only guesses at first, so it can take a few frames to get there.
      const top = place.current.name === name ? place.current.top : 0
      const back = (tries: number) => { if (gone || !box) return; box.scrollTop = top; if (tries && Math.abs(box.scrollTop - top) > 1) requestAnimationFrame(() => back(tries - 1)); else settled = true }
      back(20)
    })
    return () => { gone = true; main.current = null; if (box && settled) place.current = { name, top: box.scrollTop }; onView?.(null); kill() }
  }, [name, oldText, newText, marks, split, narrow === null, big, extra, onView])
  const jump = (f: typeof goToNextChunk) => { if (onJump) return onJump(f === goToNextChunk ? 1 : -1); const v = main.current; if (v) { v.focus(); f(v) } }
  return (
    <div className="cd-diff" ref={box}>
      <div className="cd-diffbar">
        <IconButton label={onJump ? 'Previous change (Shift+F7)' : 'Previous change'} size="s" onClick={() => jump(goToPreviousChunk)}><ArrowUp size={14} /></IconButton>
        <IconButton label={onJump ? 'Next change (F7)' : 'Next change'} size="s" onClick={() => jump(goToNextChunk)}><ArrowDown size={14} /></IconButton>
        {!narrow && <IconButton label={split ? 'Show in one column' : 'Show side by side'} size="s" onClick={() => { const n = split ? 'inline' : 'split'; setPick(n); save('diff', n) }}>{split ? <Rows2 size={14} /> : <Columns2 size={14} />}</IconButton>}
        <span className="cd-grow" />{tools}
      </div>
      {big ? <p className="cd-note">These files are too large to compare here.</p> : <div ref={host} className={cx('cd-diffhost', split && 'is-split')} />}
    </div>
  )
}
export default function DiffView({ rel, staged }: { rel: string; staged: boolean }) {
  const root = useRoot()!, tick = useWs(s => s.gitTick), file = useWs(s => s.git?.files.find(f => f.rel === rel && f.staged === staged)), [d, setD] = useState<{ oldText: string; newText: string; binary: boolean } | null>(null), [err, setErr] = useState('')
  useEffect(() => { setD(null); setErr('') }, [root, rel, staged])
  useEffect(() => {
    let on = true
    api.gitDiff(root, rel, staged).then(r => { if (on) { const n = { ...r, oldText: r.oldText.replace(/\r\n?/g, '\n'), newText: r.newText.replace(/\r\n?/g, '\n') }; setErr(''); setD(o => (o && o.oldText === n.oldText && o.newText === n.newText && o.binary === n.binary ? o : n)) } }, e => { if (on) setErr(String(e?.message ?? e)) })
    return () => { on = false }
  }, [root, rel, staged, tick])
  if (err) return <Empty icon={<FileCode2 size={20} />} title="These changes cannot be shown" body={err} />
  if (!d) return <div className="cd-center"><Spinner label="Reading changes" /></div>
  const open = <Button size="s" variant="ghost" onClick={() => openTab(L.win(L.join(root, rel)))}>Open file</Button>
  if (d.binary) return <Empty icon={<FileCode2 size={20} />} title="This is not a text file" body="It changed, but there is no text to compare." action={open} />
  if (d.oldText === d.newText) return <Empty icon={<FileCode2 size={20} />} title="No differences" body={`${L.base(rel)} matches the ${staged ? 'last commit' : 'saved version'}.`} action={open} />
  return <Compare name={rel} oldText={d.oldText} newText={d.newText} tools={<>
    {file?.status !== 'deleted' && open}
    {file && <Button size="s" icon={staged ? <Minus size={13} /> : <Plus size={13} />} onClick={() => void gitDo(r => (staged ? api.gitUnstage(r, [rel]) : api.gitStage(r, [rel])))}>{staged ? 'Leave out' : 'Add to commit'}</Button>}
  </>} />
}
