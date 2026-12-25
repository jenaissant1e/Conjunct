import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, GitBranch, GitCommitHorizontal, GitMerge, Minus, Plus, RefreshCw, Sparkles, Trash2, Undo2 } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type * as T from '../lib/types'
import { Button, confirm, contextMenu, cx, Dialog, Empty, IconButton, Popover, prompt, Spinner } from '../ui'
import { FileIcon } from './FilesPanel'
import * as L from './lib'
import { ask, gitDo, guard, openTab, refreshGit, reveal, save, saved, useRoot, useWs } from './ws'

/* ---------- branch menu, shared with the status bar ---------- */
export function BranchMenu({ trigger, side }: { trigger: React.ReactElement; side?: 'top' | 'bottom' }) {
  const [open, setOpen] = useState(false), [list, setList] = useState<string[] | null>(null), [q, setQ] = useState(''), root = useRoot(), branch = useWs(s => s.git?.branch)
  useEffect(() => { if (!open || !root) return; setQ(''); setList(null); let on = true; void guard(() => api.gitBranches(root)).then(b => { if (on) setList(b ?? []) }); return () => { on = false } }, [open, root])
  const go = async (b: string, create: boolean) => {
    setOpen(false)
    if (Object.values(useWs.getState().flags).some(f => f.dirty)) return useStore.getState().toast('Save your open files before switching branch.', 'error')
    await gitDo(r => api.gitCheckout(r, b, create), create ? `Created ${b} and switched to it` : `Switched to ${b}`)
  }
  const create = async () => {
    setOpen(false)
    const n = (await prompt({ title: 'New branch', label: 'Name', value: q.trim().replace(/\s+/g, '-'), action: 'Create' }))?.trim(); if (!n) return
    const bad = L.badBranch(n); if (bad) return useStore.getState().toast(bad, 'error')
    await go(n, true)
  }
  const shown = (list ?? []).filter(b => b.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <Popover trigger={trigger} open={open} onOpenChange={setOpen} side={side} label="Branches" className="cd-branches">
      <input className="cd-popfind" autoFocus value={q} placeholder="Find a branch" aria-label="Find a branch" onChange={e => setQ(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && shown[0]) void go(shown[0], false)
        if (e.key === 'ArrowDown') { e.preventDefault(); (e.currentTarget.parentElement?.querySelector('.cd-poplist button') as HTMLElement | null)?.focus() }
      }} />
      <div className="cd-poplist" onKeyDown={e => { const d = e.key === 'ArrowDown' ? 'nextElementSibling' : e.key === 'ArrowUp' ? 'previousElementSibling' : null; if (d) { e.preventDefault(); (document.activeElement?.[d] as HTMLElement | null)?.focus() } }}>
        {!list ? <p className="cd-note"><Spinner size={13} /> Reading branches</p> : shown.slice(0, 200).map(b => <button type="button" key={b} className="ui-item" disabled={b === branch} onClick={() => void go(b, false)}><GitBranch size={14} /><span className="ui-item-label">{b}</span>{b === branch && <Check size={14} />}</button>)}
        {list && !shown.length && <p className="cd-note">No branch matches.</p>}
      </div>
      <button type="button" className="ui-item cd-popfoot" onClick={() => void create()}><Plus size={14} /><span className="ui-item-label">New branch</span></button>
    </Popover>
  )
}

/** Builds a bounded description of the changes. Files that look like secrets are named but never read. */
async function describe(root: string, files: T.GitFile[]): Promise<string> {
  const max = 14, use = files.slice(0, max), out: L.DiffInput[] = []
  for (const f of use) {
    let diff: string | null = null
    if (!L.looksSecret(f.rel)) try { const d = await api.gitDiff(root, f.rel, f.staged); diff = d.binary ? null : L.lineDiff(d.oldText.slice(0, 200_000), d.newText.slice(0, 200_000)) } catch { /* named without contents */ }
    out.push({ rel: f.rel, status: f.status, diff })
  }
  return L.commitPrompt(out, files.length - use.length)
}
const messages = new Map<string, string>()   // half-written commit messages, per folder

export default function ChangesPanel() {
  const root = useRoot()!, git = useWs(s => s.git), err = useWs(s => s.gitError), active = useStore(s => s.activeFile), project = useStore(s => s.project!), model = useStore(s => s.models.find(m => m.key === s.modelKey))
  const [msg, setMsg] = useState(messages.get(root) ?? ''), [writing, setWriting] = useState(false), [saving, setSaving] = useState(false), here = useRef(root); here.current = root
  useEffect(() => setMsg(messages.get(root) ?? ''), [root])
  useEffect(() => { void refreshGit() }, [root])
  const type = (v: string) => { messages.set(root, v); setMsg(v) }
  if (err && !git) return <p className="cd-note is-bad">{err} <button type="button" className="cd-link" onClick={() => void refreshGit()}>Try again</button></p>
  if (!git) return <p className="cd-note"><Spinner size={14} /> Looking for changes</p>
  if (!git.isRepo) return <Empty icon={<GitCommitHorizontal size={20} />} title="Changes are not tracked yet" body="Turn on tracking to see every edit, go back to earlier versions and let an AI work in its own copy." action={<Button variant="primary" onClick={() => void gitDo(r => api.gitInit(r), 'Tracking is on')}>Turn on tracking</Button>} />

  const staged = git.files.filter(f => f.staged), work = git.files.filter(f => !f.staged), target = staged.length ? staged : work, conflicts = git.files.some(f => f.status === 'conflicted')
  const write = async () => {
    const key = useStore.getState().modelKey; if (!key) return useStore.getState().toast('No AI is connected yet. Open Connections to check.', 'error')
    const at = root; setWriting(true)
    const m = await guard(async () => L.cleanMessage(await api.quickAsk(key, await describe(at, target))))
    setWriting(false)
    if (m) { messages.set(at, m); if (here.current === at) setMsg(m) } else if (m === '') useStore.getState().toast('The AI sent back an empty message. Try again.', 'error')
  }
  const commit = async () => {
    const text = msg.trim(); if (!text || !target.length || saving) return
    if (Object.values(useWs.getState().flags).some(f => f.dirty) && !(await confirm({ title: 'Commit without your unsaved edits?', body: 'Some open files have edits that are not saved yet. They will not be part of this commit.', action: 'Commit anyway' }))) return
    setSaving(true)
    if (await gitDo(async r => { if (!staged.length) await api.gitStage(r, [...new Set(work.map(f => f.rel))]); await api.gitCommit(r, text) }, 'Committed')) type('')
    setSaving(false)
  }
  const discard = async (files: T.GitFile[]) => {
    const fresh = files.filter(f => f.status === 'untracked').length, one = files.length === 1
    if (!(await confirm({ title: one ? `Undo changes in ${L.base(files[0].rel)}?` : `Undo changes in ${files.length} files?`, danger: true, action: 'Undo changes', body: fresh === files.length ? `${one ? 'This file is new, so it moves' : 'These files are new, so they move'} to the Recycle Bin.` : `${one ? 'The file goes' : 'Files go'} back to the last committed version${fresh ? `, and ${fresh} new ${fresh === 1 ? 'file moves' : 'files move'} to the Recycle Bin` : ''}. Edits to existing files cannot be brought back.` }))) return
    await gitDo(r => api.gitDiscard(r, files.map(f => f.rel)))
  }
  const rows = (files: T.GitFile[], isStaged: boolean) => files.slice(0, 500).map(f => {
    const id = L.diffTab(f.rel, isStaged), full = L.win(L.join(root, f.rel)), st = L.STATUS[f.status]
    const flip = () => void gitDo(r => (isStaged ? api.gitUnstage(r, [f.rel]) : api.gitStage(r, [f.rel])))
    return (
      <div key={id} className={cx('cd-change', active === id && 'is-sel', f.status === 'modified' || f.status === 'renamed' ? 'is-mod' : f.status === 'deleted' || f.status === 'conflicted' ? 'is-bad' : 'is-new')} onContextMenu={e => contextMenu(e, [
        { label: 'See changes', onSelect: () => openTab(id) }, { label: 'Open file', disabled: f.status === 'deleted', onSelect: () => openTab(full) }, { label: 'Ask about these changes', onSelect: () => ask(`Review my changes in \`${f.rel}\`: `) }, 'sep',
        { label: isStaged ? 'Leave out of the commit' : 'Add to the commit', onSelect: flip }, { label: 'Show in File Explorer', disabled: f.status === 'deleted', onSelect: () => void reveal(full) }, ...(isStaged ? [] : ['sep' as const, { label: 'Undo changes', danger: true, onSelect: () => void discard([f]) }]),
      ])}>
        <button type="button" className="cd-changemain" title={`${f.rel}\n${st.label}`} onClick={() => openTab(id)}>
          <span className="cd-ficon"><FileIcon name={f.rel} /></span><span className="cd-name">{L.base(f.rel)}</span><span className="cd-dir">{L.parent(f.rel)}</span>
          <span className="cd-nums">{f.added > 0 && <b className="is-add">+{f.added}</b>}{f.removed > 0 && <b className="is-del">-{f.removed}</b>}</span><span className="cd-stat" aria-label={st.label}>{st.letter}</span>
        </button>
        <span className="cd-rowacts">
          {!isStaged && <IconButton label="Undo changes" size="s" onClick={() => void discard([f])}><Undo2 size={13} /></IconButton>}
          <IconButton label={isStaged ? 'Leave out of the commit' : 'Add to the commit'} size="s" onClick={flip}>{isStaged ? <Minus size={13} /> : <Plus size={13} />}</IconButton>
        </span>
      </div>
    )
  })
  return (
    <div className="cd-changes">
      <div className="cd-pad">
        <div className="cd-branchrow">
          <BranchMenu trigger={<button type="button" className="cd-chip" title="Switch branch"><GitBranch size={13} /><span>{git.branch || 'No branch'}</span><ChevronDown size={12} /></button>} />
          {(git.ahead > 0 || git.behind > 0) && <span className="cd-dir">{[git.ahead && `${git.ahead} ahead`, git.behind && `${git.behind} behind`].filter(Boolean).join(', ')}</span>}
          <span className="cd-grow" /><IconButton label="Refresh" size="s" onClick={() => void refreshGit()}><RefreshCw size={13} /></IconButton>
        </div>
        <div className="cd-commit">
          <textarea value={msg} rows={Math.min(8, Math.max(2, msg.split('\n').length))} placeholder="What changed?" aria-label="Commit message" onChange={e => type(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); void commit() } }} />
          <div className="cd-commitbar">
            <Button size="s" variant="ghost" icon={<Sparkles size={13} />} loading={writing} disabled={!target.length} title={model ? `Uses ${model.name} on your plan` : undefined} onClick={() => void write()}>Write message with AI</Button>
          </div>
        </div>
        <Button variant="primary" className="cd-wide" loading={saving} disabled={!msg.trim() || !target.length || conflicts} title="Ctrl+Enter" onClick={() => void commit()}>{staged.length || !work.length ? `Commit${staged.length ? ` ${staged.length} ${staged.length === 1 ? 'file' : 'files'}` : ''}` : `Commit all ${L.changedCount(work)} ${L.changedCount(work) === 1 ? 'file' : 'files'}`}</Button>
        {conflicts && <p className="cd-sum is-bad">Some files have conflicts. Open them, or ask the AI to resolve them, then add them to the commit.</p>}
      </div>
      <div className="cd-scroll">
        {!git.files.length && <p className="cd-note">No changes since the last commit.</p>}
        {staged.length > 0 && <Section id="staged" title="In this commit" count={staged.length} acts={<IconButton label="Leave all out" size="s" onClick={() => void gitDo(r => api.gitUnstage(r, staged.map(f => f.rel)))}><Minus size={13} /></IconButton>}>{rows(staged, true)}</Section>}
        {work.length > 0 && <Section id="work" title="Changes" count={work.length} acts={<><IconButton label="Undo all changes" size="s" onClick={() => void discard(work)}><Undo2 size={13} /></IconButton><IconButton label="Add all to the commit" size="s" onClick={() => void gitDo(r => api.gitStage(r, work.map(f => f.rel)))}><Plus size={13} /></IconButton></>}>{rows(work, false)}{work.length > 500 && <p className="cd-note">and {work.length - 500} more</p>}</Section>}
        <Copies project={project.path} />
        <History root={root} />
      </div>
    </div>
  )
}

function Section({ id, title, count, acts, children, shut = false }: { id: string; title: string; count?: number; acts?: React.ReactNode; children: React.ReactNode; shut?: boolean }) {
  const [open, setOpen] = useState(() => saved('sec:' + id, !shut))
  return (
    <section className="cd-section">
      <div className="cd-sechead">
        <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); save('sec:' + id, !open) }}><span className={cx('cd-chev', open && 'is-open')}><ChevronRight size={13} /></span>{title}{count !== undefined && <span className="cd-count">{count}</span>}</button>
        <span className="cd-rowacts">{acts}</span>
      </div>
      {open && children}
    </section>
  )
}
function History({ root }: { root: string }) {
  const tick = useWs(s => s.gitTick), [list, setList] = useState<T.GitCommit[]>([]), [n, setN] = useState(20)
  useEffect(() => { let on = true; api.gitLog(root, n).then(l => { if (on) setList(l) }, () => { if (on) setList([]) }); return () => { on = false } }, [root, n, tick])
  if (!list.length) return null
  return (
    <Section id="log" title="Recent commits">
      {list.map(c => <div key={c.hash} className="cd-log" title={`${c.subject}\n${c.author}, ${c.short}`} onContextMenu={e => contextMenu(e, [{ label: 'Copy commit id', onSelect: () => void navigator.clipboard.writeText(c.hash) }, { label: 'Ask about this commit', onSelect: () => ask(`About commit ${c.short} ("${c.subject}"): `) }])}><span className="cd-name">{c.subject}</span><span className="cd-dir">{L.ago(L.commitMs(c))}</span></div>)}
      {list.length >= n && n < 200 && <button type="button" className="cd-link cd-more" onClick={() => setN(n + 40)}>Show more</button>}
    </Section>
  )
}
function Copies({ project }: { project: string }) {
  const tick = useWs(s => s.gitTick), sessions = useStore(s => s.sessions), [list, setList] = useState<T.Worktree[]>([]), [busy, setBusy] = useState(''), [clash, setClash] = useState<{ detail: string; conflicts: string[] } | null>(null), n = useRef(0)
  const load = () => { const id = ++n.current; api.worktreeList(project).then(l => { if (id === n.current) setList(l.filter(w => !w.main)) }, () => { if (id === n.current) setList([]) }) }
  useEffect(() => { load(); return () => { n.current++ } }, [project, tick])
  if (!list.length && !clash) return null
  const merge = async (w: T.Worktree, name: string) => {
    const base = sessions.find(s => s.id === w.sessionId)?.worktree?.base ?? 'the main branch'
    if (!(await confirm({ title: 'Bring these changes into your project?', body: `Everything committed in "${name}" is merged into ${base} in the main folder.${w.dirty ? ` ${w.dirty} ${w.dirty === 1 ? 'file in it is' : 'files in it are'} not committed yet.` : ''}`, action: 'Merge' }))) return
    setBusy(w.path)
    const r = await guard(() => api.worktreeMerge(w.sessionId!)); setBusy('')
    if (r) r.conflicts.length ? setClash(r) : useStore.getState().toast(r.detail, 'ok')
    await refreshGit(); load()
  }
  const remove = async (w: T.Worktree, name: string) => {
    if (!(await confirm({ title: `Remove the copy "${name}"?`, body: w.dirty ? `${w.dirty} ${w.dirty === 1 ? 'file has' : 'files have'} changes that are not committed. They are lost for good.` : 'The folder is deleted. Work that is already merged stays in your project.', action: 'Remove', danger: true }))) return
    setBusy(w.path); await guard(() => api.worktreeRemove(project, w.path, w.dirty > 0)); setBusy(''); load()
  }
  return (
    <Section id="copies" title="Separate copies" count={list.length}>
      {list.map(w => {
        const s = sessions.find(x => x.id === w.sessionId), name = s?.title || w.branch
        return (
          <div key={w.path} className="cd-copy" title={w.path}>
            <button type="button" className="cd-changemain" disabled={!s} onClick={() => s && void useStore.getState().openSession(s.id)}><span className="cd-ficon"><GitBranch size={14} /></span><span className="cd-two"><span className="cd-name">{name}</span><span className="cd-dir">{w.branch}{w.dirty ? `, ${w.dirty} not committed` : ''}</span></span></button>
            {busy === w.path ? <Spinner size={13} /> : <span className="cd-rowacts is-on">
              {w.sessionId && <IconButton label="Merge into the project" size="s" onClick={() => void merge(w, name)}><GitMerge size={13} /></IconButton>}
              <IconButton label="Remove this copy" size="s" onClick={() => void remove(w, name)}><Trash2 size={13} /></IconButton></span>}
          </div>
        )
      })}
      <Dialog open={!!clash} onClose={() => setClash(null)} title="Some files changed in both places" footer={<><Button variant="ghost" onClick={() => setClash(null)}>Close</Button><Button variant="primary" onClick={() => { ask(`Merging left conflicts in these files. Look at both versions and resolve them:\n${clash!.conflicts.map(c => `- ${c}`).join('\n')}\n`); setClash(null) }}>Ask the AI to resolve them</Button></>}>
        <p className="ui-dialog-text">{clash?.detail}</p><ul className="cd-clash">{clash?.conflicts.map(c => <li key={c}>{c}</li>)}</ul>
      </Dialog>
    </Section>
  )
}
