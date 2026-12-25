import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ChevronsDownUp, File, FileCode2, FileImage, FileJson, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, LocateFixed } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { FsEntry } from '../lib/types'
import { confirm, contextMenu, cx, IconButton, Spinner, type MenuItem } from '../ui'
import * as L from './lib'
import { collapseAll, loadDir, refreshTree, revealInTree, select, toggle, useTree } from './tree'
import { ask, guard, reveal, useRoot, useWs } from './ws'

const ROW = 26
type Edit = { mode: 'file' | 'folder'; dir: string } | { mode: 'rename'; entry: FsEntry }
export function FileIcon({ name, size = 15 }: { name: string; size?: number }) {
  const I = L.isImage(name) ? FileImage : /\.(jsonc?|toml|ya?ml|lock)$/i.test(name) ? FileJson : /\.(md|mdx|txt|rst)$|^(readme|license)/i.test(name) ? FileText : /\.[a-z0-9+#]+$/i.test(name) ? FileCode2 : File
  return <I size={size} aria-hidden />
}
const mark = (s: L.Status | undefined) => (s === 'modified' || s === 'renamed' ? 'is-mod' : s === 'added' || s === 'untracked' ? 'is-new' : s === 'deleted' || s === 'conflicted' ? 'is-bad' : undefined)

export default function FilesPanel() {
  const root = useRoot()!, { dirs, open, loading, errors, selected, revealTick } = useTree(), active = useStore(s => s.activeFile), git = useWs(s => s.git)
  const [edit, setEdit] = useState<Edit | null>(null), [view, setView] = useState({ top: 0, h: 600 }), box = useRef<HTMLDivElement>(null), typed = useRef({ s: '', t: 0 })
  const rows = useMemo(() => L.flatten(root, dirs, open), [root, dirs, open]), status = useMemo(() => L.statusMap(root, git?.files ?? []), [root, git])
  const at = rows.findIndex(r => L.norm(r.entry.path) === selected), sel = rows[at]?.entry
  // The name box for a new item takes a row of its own under its folder.
  const slot = edit && edit.mode !== 'rename' ? (L.norm(edit.dir) === L.norm(root) ? 0 : rows.findIndex(r => L.norm(r.entry.path) === L.norm(edit.dir)) + 1) : -1
  const count = rows.length + (slot >= 0 ? 1 : 0), { from, to } = L.windowed(count, ROW, view.top, view.h)

  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setView({ top: el.scrollTop, h: el.clientHeight })); ro.observe(el); return () => ro.disconnect() }, [])
  useEffect(() => { if (active && L.parseTab(active).kind === 'file') void revealInTree(active) }, [active, root])
  const scrollTo = (i: number) => { const el = box.current; if (!el || i < 0) return; const y = i * ROW; if (y < el.scrollTop) el.scrollTop = y; else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight }
  useEffect(() => { const i = rows.findIndex(r => L.norm(r.entry.path) === selected), el = box.current; if (!el || i < 0) return; const y = i * ROW; if (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, y - el.clientHeight / 2) }, [revealTick])
  useEffect(() => { if (slot >= 0) scrollTo(slot) }, [slot])

  const openRow = (e: FsEntry) => { select(e.path); if (e.dir) toggle(e.path); else useStore.getState().openFile(e.path) }
  const targetDir = () => (!sel ? root : sel.dir ? sel.path : L.win(L.parent(sel.path)))
  const create = (mode: 'file' | 'folder', dir = targetDir()) => { if (L.norm(dir) !== L.norm(root)) toggle(dir, true); setEdit({ mode, dir }) }
  const trash = async (e: FsEntry) => {
    const s = useStore.getState(), unsaved = s.openFiles.some(f => L.inside(e.path, f) && useWs.getState().flags[L.norm(f)]?.dirty)
    if (!(await confirm({ title: `Delete ${e.name}?`, body: `${e.dir ? 'The folder and everything in it move' : 'It moves'} to the Recycle Bin, where you can get it back.${unsaved ? ' Unsaved edits are lost.' : ''}`, action: 'Delete', danger: true }))) return
    if (!(await guard(async () => { await api.fsTrash(e.path); return true }))) return
    const docs = await import('./docs')
    for (const f of [...useStore.getState().openFiles]) if (L.parseTab(f).kind === 'file' && L.inside(e.path, f)) { docs.drop(f, true); useStore.getState().closeFile(f) }
    await loadDir(L.parent(e.path)); box.current?.focus()
  }
  const commit = async (name: string): Promise<string | null> => {
    const bad = L.badName(name); if (bad || !edit) return bad
    const n = name.trim()
    if (edit.mode === 'rename') {
      const e = edit.entry, dir = L.parent(e.path), next = L.win(L.join(dir, n)); if (n === e.name) { setEdit(null); return null }
      const st = useStore.getState(), moved = st.openFiles.filter(f => L.parseTab(f).kind === 'file' && L.inside(e.path, f))
      if (moved.some(f => useWs.getState().flags[L.norm(f)]?.dirty)) return 'Save your edits first, then rename.'
      try { await api.fsRename(e.path, next) } catch (x) { return String(x instanceof Error ? x.message : x) }
      const swap = (f: string) => (moved.includes(f) ? L.win(next + L.slash(f).slice(L.slash(e.path).length)) : f)
      useStore.setState(s => ({ openFiles: s.openFiles.map(swap), activeFile: s.activeFile && swap(s.activeFile) }))
      await loadDir(dir); select(next)
    } else {
      const path = L.win(L.join(edit.dir, n))
      if ((dirs.get(L.norm(edit.dir)) ?? []).some(x => x.name.toLowerCase() === n.toLowerCase())) return `"${n}" already exists here.`
      try { await api.fsCreate(path, edit.mode === 'folder') } catch (x) { return String(x instanceof Error ? x.message : x) }
      await loadDir(edit.dir); select(path)
      if (edit.mode === 'file') useStore.getState().openFile(path)
    }
    setEdit(null); requestAnimationFrame(() => box.current?.focus()); return null
  }
  const menuFor = (e: FsEntry): MenuItem[] => [
    ...(e.dir ? [] : [{ label: 'Open', onSelect: () => openRow(e) }] as MenuItem[]),
    { label: `Ask about this ${e.dir ? 'folder' : 'file'}`, onSelect: () => ask(`About \`${L.rel(root, e.path)}\`: `) }, 'sep',
    { label: 'New file', onSelect: () => create('file', e.dir ? e.path : L.win(L.parent(e.path))) }, { label: 'New folder', onSelect: () => create('folder', e.dir ? e.path : L.win(L.parent(e.path))) }, 'sep',
    { label: 'Show in File Explorer', onSelect: () => void reveal(e.path) },
    { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(L.win(e.path)) },
    { label: 'Rename', shortcut: 'F2', onSelect: () => setEdit({ mode: 'rename', entry: e }) },
    { label: 'Delete', shortcut: 'Del', danger: true, onSelect: () => void trash(e) },
  ]
  const blank: MenuItem[] = [{ label: 'New file', onSelect: () => create('file', root) }, { label: 'New folder', onSelect: () => create('folder', root) }, 'sep', { label: 'Refresh', onSelect: () => void refreshTree() }, { label: 'Show in File Explorer', onSelect: () => void reveal(root) }]

  const key = (e: React.KeyboardEvent) => {
    if (edit) return
    const go = (i: number) => { const r = rows[L.clamp(i, 0, rows.length - 1)]; if (!r) return; e.preventDefault(); select(r.entry.path); scrollTo(rows.indexOf(r)) }
    const r = rows[at]
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? 0 : at - 1)
    else if (e.key === 'Home') go(0); else if (e.key === 'End') go(rows.length - 1)
    else if (e.key === 'PageDown') go(at + Math.floor(view.h / ROW)); else if (e.key === 'PageUp') go(at - Math.floor(view.h / ROW))
    else if (e.key === 'ArrowRight' && r?.entry.dir) { e.preventDefault(); if (!r.open) toggle(r.entry.path, true); else go(at + 1) }
    else if (e.key === 'ArrowLeft' && r) { e.preventDefault(); if (r.open) toggle(r.entry.path, false); else { const up = rows.findIndex(x => L.norm(x.entry.path) === L.norm(L.parent(r.entry.path))); if (up >= 0) go(up) } }
    else if ((e.key === 'Enter' || e.key === ' ') && r) { e.preventDefault(); openRow(r.entry) }
    else if (e.key === 'F2' && r) { e.preventDefault(); setEdit({ mode: 'rename', entry: r.entry }) }
    else if (e.key === 'Delete' && r) { e.preventDefault(); void trash(r.entry) }
    else if (((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') && r) { const b = document.getElementById(`cd-row-${at}`)?.getBoundingClientRect(); contextMenu({ preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(), clientX: (b?.left ?? 0) + 40, clientY: b?.bottom ?? 0 }, menuFor(r.entry)) }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      const q = typed.current; q.s = Date.now() - q.t < 700 ? q.s + e.key.toLowerCase() : e.key.toLowerCase(); q.t = Date.now()
      const start = q.s.length > 1 ? Math.max(0, at) : at + 1
      for (let n = 0; n < rows.length; n++) { const i = (start + n) % rows.length; if (rows[i].entry.name.toLowerCase().startsWith(q.s)) { go(i); break } }
    }
  }
  const error = errors.get(L.norm(root)), busy = loading.has(L.norm(root))
  return (
    <>
      <div className="cd-tools">
        <span className="cd-grow" />
        <IconButton label="New file" size="s" onClick={() => create('file')}><FilePlus2 size={15} /></IconButton>
        <IconButton label="New folder" size="s" onClick={() => create('folder')}><FolderPlus size={15} /></IconButton>
        <IconButton label="Find the open file in this list" size="s" disabled={!active || L.parseTab(active).kind !== 'file'} onClick={() => active && void revealInTree(active)}><LocateFixed size={15} /></IconButton>
        <IconButton label="Close all folders" size="s" onClick={collapseAll}><ChevronsDownUp size={15} /></IconButton>
      </div>
      <div ref={box} className="cd-tree" role="tree" aria-label="Files" tabIndex={0} aria-activedescendant={at >= 0 && at + (slot >= 0 && at >= slot ? 1 : 0) >= from ? `cd-row-${at}` : undefined} onKeyDown={key}
        onScroll={e => { const top = e.currentTarget.scrollTop; setView(v => ({ ...v, top })) }} onContextMenu={e => contextMenu(e, blank)} onClick={e => { if (e.target === e.currentTarget) select(null) }}>
        {error ? <p className="cd-note is-bad">{error} <button type="button" className="cd-link" onClick={() => void loadDir(root)}>Try again</button></p>
          : busy ? <p className="cd-note"><Spinner size={14} /> Reading the folder</p>
          : !rows.length && !edit ? <p className="cd-note">This folder is empty. Create a file, or ask the AI to start something.</p> : null}
        <div style={{ height: count * ROW, position: 'relative' }}>
          {Array.from({ length: Math.max(0, to - from) }, (_, n) => {
            const i = from + n, style = { top: i * ROW }
            if (i === slot && edit) return <NameBox key="new" style={style} depth={slot ? rows[slot - 1].depth + 1 : 0} dir={edit.mode === 'folder'} value="" onDone={commit} onCancel={() => setEdit(null)} />
            const ri = slot >= 0 && i > slot ? i - 1 : i, r = rows[ri]; if (!r) return null
            const e = r.entry, k = L.norm(e.path), st = e.dir ? status.dirs.get(k) : status.files.get(k)
            if (edit?.mode === 'rename' && edit.entry.path === e.path) return <NameBox key={k} style={style} depth={r.depth} dir={e.dir} value={e.name} onDone={commit} onCancel={() => { setEdit(null); box.current?.focus() }} />
            return (
              <div key={k} id={`cd-row-${ri}`} role="treeitem" aria-level={r.depth + 1} aria-selected={ri === at} aria-expanded={e.dir ? r.open : undefined} title={e.name + (st ? `\n${e.dir ? 'Has changes' : L.STATUS[st].label}` : '')}
                className={cx('cd-row', ri === at && 'is-sel', active && L.norm(active) === k && 'is-active', e.ignored && 'is-ignored', mark(st))} style={{ ...style, paddingLeft: 8 + r.depth * 14 }}
                onClick={() => openRow(e)} onContextMenu={ev => { select(e.path); contextMenu(ev, menuFor(e)) }}>
                {Array.from({ length: r.depth }, (_, d) => <i key={d} className="cd-guide" style={{ left: 15 + d * 14 }} />)}
                <span className={cx('cd-chev', r.open && 'is-open')}>{e.dir && (loading.has(k) ? <Spinner size={11} /> : <ChevronRight size={13} />)}</span>
                <span className="cd-ficon">{e.dir ? r.open ? <FolderOpen size={15} /> : <Folder size={15} /> : <FileIcon name={e.name} />}</span>
                <span className="cd-name">{e.name}</span>
                {st && <span className="cd-stat" aria-label={L.STATUS[st].label}>{e.dir ? '•' : L.STATUS[st].letter}</span>}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}

function NameBox({ value, depth, dir, style, onDone, onCancel }: { value: string; depth: number; dir: boolean; style: React.CSSProperties; onDone: (n: string) => Promise<string | null>; onCancel: () => void }) {
  const [v, setV] = useState(value), [err, setErr] = useState<string | null>(null), busy = useRef(false), done = useRef(false), ref = useRef<HTMLInputElement>(null)
  useEffect(() => { const el = ref.current; if (!el) return; el.focus(); const dot = value.lastIndexOf('.'); el.setSelectionRange(0, !dir && dot > 0 ? dot : value.length) }, [])
  const go = async () => { if (busy.current || done.current) return; busy.current = true; const e = await onDone(v); busy.current = false; if (e) setErr(e); else done.current = true }
  return (
    <div className="cd-row is-edit" style={{ ...style, paddingLeft: 8 + depth * 14 }} onClick={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}>
      <span className="cd-chev" /><span className="cd-ficon">{dir ? <Folder size={15} /> : <FileIcon name={v} />}</span>
      <input ref={ref} value={v} aria-label={dir ? 'Folder name' : 'File name'} aria-invalid={!!err} spellCheck={false} onChange={e => { setV(e.target.value); setErr(null) }}
        onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter' && !e.nativeEvent.isComposing) void go(); if (e.key === 'Escape') { e.preventDefault(); done.current = true; onCancel() } }}
        onBlur={() => { if (done.current || busy.current) return; if (!v.trim() || v === value || err) { done.current = true; onCancel() } else void go() }} />
      {err && <span className="cd-nameerr" role="alert">{err}</span>}
    </div>
  )
}
