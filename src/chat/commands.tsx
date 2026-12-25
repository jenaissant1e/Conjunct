// What each "/" command does, and the small dialogs some of them need.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { create } from 'zustand'
import { Check, Search } from 'lucide-react'
import { save } from '@tauri-apps/plugin-dialog'
import { isTauri } from '@tauri-apps/api/core'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Access, Checkpoint, Message, ProviderId, Session, SlashCommand } from '../lib/types'
import { Button, cx, Dialog, Logo, prompt, Switch } from '../ui'
import { EffortSlider } from './EffortSlider'
import { confirmFull, copyText, draftKey, focusComposer, sendMessage, setDraft, useLocal } from './local'
import { uniqueLive, type Command } from './logic/commands'
import { effortLabel, groupModels, SOURCE } from './logic/models'
import { ago, compact, textOf } from './logic/parts'
import { compactSession } from './Compact'
import { contextUse } from './logic/compaction'
import { pointAt } from './logic/revert'
import { rank } from './logic/triggers'
import { SMALL_LISTS } from '../lib/limits'
import { Lru } from '../lib/lru'
import { openSettings } from '../shell/state'
import { askFull, currentAccess, ModeList, useAccess } from './access'
import { nextMode } from './logic/access'

type Dlg = { kind: 'resume' | 'help'; q: string; own?: Command[]; live?: SlashCommand[] } | { kind: 'effort' | 'permissions' | 'context' | 'rewind' }
export const useCommandDialog = create<{ d: Dlg | null }>(() => ({ d: null }))
const show = (d: Dlg | null) => useCommandDialog.setState({ d })

/* ---------- live commands ---------- */
const cache = new Lru<string, Promise<SlashCommand[]>>('commands', SMALL_LISTS)
/** The engine's own list. Failures count as "no commands" and are asked again next time. */
export function liveCommands(provider: ProviderId, project?: string): Promise<SlashCommand[]> {
  const k = `${provider}|${project ?? ''}`; let p = cache.get(k)
  if (!p) { p = api.commandsList(provider, project).then(l => { if (!l.length) cache.delete(k); return uniqueLive(l) }, () => { cache.delete(k); return [] }); cache.set(k, p) }
  return p
}
const none: SlashCommand[] = []
export function useLiveCommands(provider: ProviderId | undefined, project: string | undefined, open: boolean) {
  const [r, set] = useState<{ k: string; l: SlashCommand[] }>({ k: '', l: none }), k = `${provider}|${project ?? ''}`
  useEffect(() => { if (!provider) return; let on = true; void liveCommands(provider, project).then(l => on && set({ k, l })); return () => { on = false } }, [k, open])
  return r.k === k ? r.l : none
}

/* ---------- shared actions ---------- */
export const setAccess = async (a: Access): Promise<boolean> => {
  const st = useStore.getState(), s = st.session
  if (a === currentAccess()) return true
  if (a === 'full' && !(s && useLocal.getState().fullOk.includes(s.id))) { if (!(await askFull())) return false; if (s) confirmFull(s.id) }
  if (s) { await st.patchSession(s.id, { access: a }); return useStore.getState().session?.access === a }
  useLocal.setState({ newAccess: a }); return true
}
let turn: Promise<unknown> = Promise.resolve()
/** One step at a time, so quick presses each count. */
export const cycleAccess = () => (turn = turn.then(() => setAccess(nextMode(currentAccess()))))
export const openRules = () => openSettings('permissions', 'Rules')
export const setGoal = async (goal: string) => { const s = useStore.getState().session; if (s) await useStore.getState().patchSession(s.id, { goal }); else useLocal.setState({ newGoal: goal }) }
export const askGoal = async () => {
  const s = useStore.getState().session, g = await prompt({ title: 'Goal for this session', label: 'The AI keeps this in mind in every reply', value: (s ? s.goal : useLocal.getState().newGoal) || '', action: 'Save goal' })
  if (g) await setGoal(g)
}
export const review = (checkpointId: string) => window.dispatchEvent(new CustomEvent('vc:review', { detail: { checkpointId } }))
const safeName = (t: string) => t.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)

async function exportSession(s: Session) {
  const st = useStore.getState()
  await st.guard(async () => {
    const name = `${safeName(s.title) || 'Session'}.md`, path = isTauri() ? await save({ title: 'Export session', defaultPath: name, filters: [{ name: 'Markdown', extensions: ['md'] }] }) : name
    if (!path) return
    await api.sessionExport(s.id, path); st.toast('Session exported.', 'ok')
  })
}
const INIT = 'Look through this project and write an AGENTS.md in its root folder: a short guide for AI assistants working here. Include what the project is, how the folders are organised, the exact commands to install, run, test and build it, and the conventions the code really follows. Only state what you found in the files. If AGENTS.md already exists, improve it and keep what is still correct.'

export interface RunContext { own: Command[]; live: SlashCommand[]; checkpoints: Checkpoint[]; attach: () => void }
/** Runs one of our commands. Returns text that should go back into the message box, if any. */
export async function runCommand(c: Command, args: string, x: RunContext): Promise<string | void> {
  const st = useStore.getState(), s = st.session, latest = [...x.checkpoints].sort((a, b) => b.createdAt - a.createdAt)[0]
  switch (c.id) {
    case 'new': return st.newSession()
    case 'resume': return show({ kind: 'resume', q: args })
    case 'model': {
      if (args) { const m = groupModels(st.models, [], args)[0]?.models[0]; if (m) { st.selectModel(m.key); return st.toast(`Now using ${m.name}.`, 'ok') } st.toast(`No AI matches "${args}".`) }
      return useStore.setState({ modelPickerOpen: true })
    }
    case 'effort': {
      const m = st.models.find(q => q.key === st.modelKey), e = args && m?.efforts.find(q => q.toLowerCase() === args.toLowerCase() || effortLabel(q).toLowerCase() === args.toLowerCase())
      if (m && e) { st.selectModel(m.key, e); return st.toast(`Thinking level: ${effortLabel(e)}.`, 'ok') }
      return show({ kind: 'effort' })
    }
    case 'goal': return args ? (await setGoal(args), st.toast('Goal set.', 'ok')) : askGoal()
    case 'plan': {
      if (!(await setAccess('read'))) return `/${c.name} ${args}`
      if (!args) return
      await sendMessage(`Make a plan for this. Look through the project first, then list the steps, the files each step touches, and any risks or open questions. Do not change anything yet.\n\n${args}`, []); return
    }
    case 'compact': return void compactSession(args)
    case 'rewind': return show({ kind: 'rewind' })
    case 'diff': if (latest) review(latest.id); return
    case 'review': if (latest) review(latest.id); await sendMessage(`Review the latest changes in this project. Look for mistakes, missing cases, security problems and anything that no longer fits together. List what you find by importance with file and line. Do not change files.${args ? `\n\nLook especially at: ${args}` : ''}`, []); return
    case 'init': await sendMessage(INIT, []); return
    case 'permissions': case 'context': return show({ kind: c.id })
    case 'usage': return st.setView('usage')
    case 'memory': return st.setView('vault')
    case 'mcp': case 'skills': case 'plugin': return st.setView('extensions')
    case 'compare': return st.setView('compare')
    case 'artifacts': return st.setView('artifacts')
    case 'rename': { if (!s) return; const t = args || (await prompt({ title: 'Rename session', label: 'Name', value: s.title, action: 'Rename' })); if (t) await st.patchSession(s.id, { title: t }); return }
    case 'export': return s ? exportSession(s) : undefined
    case 'copy': { const m = s?.messages.filter(q => q.role === 'assistant' && textOf(q)).pop(); if (m) await copyText(textOf(m)); return }
    case 'find': window.dispatchEvent(new Event('vc:find')); return
    case 'attach': return x.attach()
    case 'help': return show({ kind: 'help', q: args, own: x.own, live: x.live })
  }
}

/* ---------- dialogs ---------- */
interface Row { id: string; main: ReactNode; sub?: ReactNode; side?: ReactNode; run: () => void }
function PickList({ q, setQ, rows, empty, placeholder, label }: { q: string; setQ: (s: string) => void; rows: Row[]; empty: string; placeholder: string; label: string }) {
  const [hot, setHot] = useState(0); useEffect(() => setHot(0), [q])
  useEffect(() => { document.getElementById(`ch-pl-${hot}`)?.scrollIntoView({ block: 'nearest' }) }, [hot])
  return (
    <div className="ch-models-box"><div className="ch-models">
      <div className="ch-models-search"><Search size={15} aria-hidden /><input data-autofocus value={q} placeholder={placeholder} aria-label={placeholder} role="combobox" aria-expanded aria-controls="ch-pl" aria-activedescendant={`ch-pl-${hot}`} spellCheck={false} onChange={e => setQ(e.target.value)} onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setHot(Math.min(rows.length - 1, hot + 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setHot(Math.max(0, hot - 1)) } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); rows[hot]?.run() }
      }} /></div>
      <div className="ch-models-list" id="ch-pl" role="listbox" aria-label={label}>{rows.map((r, i) => <div key={r.id} id={`ch-pl-${i}`} role="option" aria-selected={i === hot} className={cx('ch-row', i === hot && 'is-hot')} onPointerMove={() => i !== hot && setHot(i)} onClick={r.run}><span className="ch-row-text"><b>{r.main}</b>{r.sub && <small>{r.sub}</small>}</span>{r.side && <span className="ch-dim ch-num">{r.side}</span>}</div>)}{!rows.length && <p className="ch-models-none">{empty}</p>}</div>
    </div></div>
  )
}
function Resume({ first }: { first: string }) {
  const [q, setQ] = useState(first), [hits, setHits] = useState<Map<string, string>>(new Map()), sessions = useStore(s => s.sessions), space = useStore(s => s.space), here = useStore(s => s.session?.id)
  useEffect(() => { const t = q.trim(); if (t.length < 2) return setHits(new Map()); let on = true; const h = setTimeout(() => api.sessionsSearch(t).then(l => on && setHits(new Map(l.map(x => [x.sessionId, x.snippet]))), () => on && setHits(new Map())), 180); return () => { on = false; clearTimeout(h) } }, [q])
  const rows = useMemo(() => { const l = sessions.filter(s => s.space === space && !s.archived && s.id !== here), named = rank(l, q.trim(), s => s.title, 40); return [...named, ...l.filter(s => hits.has(s.id) && !named.includes(s))] }, [sessions, space, here, q, hits])
  return <PickList q={q} setQ={setQ} label="Sessions" placeholder="Search titles and messages" empty="No session matches that." rows={rows.map(s => ({ id: s.id, main: s.title || 'Untitled', sub: hits.get(s.id) ?? s.preview, side: ago(s.updatedAt), run: () => { show(null); void useStore.getState().openSession(s.id) } }))} />
}
function Help({ first, own, live }: { first: string; own: Command[]; live: SlashCommand[] }) {
  const [q, setQ] = useState(first)
  // Choosing one puts it in the message box, where Enter runs it.
  const put = (name: string) => { const st = useStore.getState(); show(null); setDraft(draftKey(st.session, st.space), { text: `/${name} ` }); setTimeout(focusComposer, 160) }
  const all = [...live.map(c => ({ name: c.name, more: '', text: c.description, hint: c.hint, by: SOURCE[c.provider] })), ...own.map(c => ({ name: c.name, more: c.aliases?.map(a => `/${a}`).join(' ') ?? '', text: c.text, hint: c.hint, by: 'Conjunct' }))]
  return <PickList q={q} setQ={setQ} label="Commands" placeholder="Search commands" empty="No command matches that." rows={rank(all, q.trim().replace(/^\//, ''), c => `${c.name} ${c.more} ${c.text}`, 200).map(c => ({ id: c.by + c.name, main: <><code>/{c.name}</code>{c.hint && <span className="ch-dim"> {c.hint}</span>}{c.more && <span className="ch-dim"> or {c.more}</span>}</>, sub: c.text, side: c.by, run: () => put(c.name) }))} />
}
function Rewind({ session, checkpoints }: { session: Session; checkpoints: Checkpoint[] }) {
  const list = session.messages.flatMap(m => (m.role === 'user' ? [{ m, cp: pointAt(session.messages, checkpoints, m.id) }] : [])).reverse()
  const [at, setAt] = useState<string | null>(null), [files, setFiles] = useState(false), [busy, setBusy] = useState(false), cur = list.find(x => x.m.id === at), running = useStore(s => !!s.busy[session.id])
  const go = async (cur: { m: Message; cp?: Checkpoint }) => {
    setBusy(true); const st = useStore.getState()
    await st.guard(async () => {
      const safety = files && cur.cp ? await api.checkpointRestore(cur.cp.id) : null
      const t = await api.sessionRevert(session.id, cur.m.id, safety?.id)
      if (useStore.getState().session?.id === t.id) useStore.setState({ session: t })
      setDraft(session.id, { text: textOf(cur.m), attachments: cur.m.attachments ?? [] }); show(null); st.toast(files && cur.cp ? 'Went back. Files are as they were then.' : 'Went back.', 'ok')
    })
    setBusy(false)
  }
  return <>
    <p className="ui-dialog-text">Pick a message. It returns to the message box, and it and everything after it leave this session. To keep both, use Branch from here instead.</p>
    <div className="ch-rewind" role="radiogroup" aria-label="Messages">{list.map(({ m, cp }) => <button key={m.id} type="button" role="radio" aria-checked={m.id === at} className="ch-row" onClick={() => { setAt(m.id); if (!cp) setFiles(false) }}><span className="ch-row-text"><b>{textOf(m) || 'Attachment'}</b></span><span className="ch-dim ch-num">{ago(m.createdAt)}</span>{m.id === at && <Check size={14} />}</button>)}</div>
    <footer className="ch-dlg-foot">{cur?.cp && <label className="ch-check"><Switch checked={files} onChange={setFiles} label="Also put files back" />Also put files back to how they were then</label>}<span className="ch-grow" />
      <Button variant="danger" loading={busy} disabled={!cur || running} onClick={() => cur && go(cur)}>Go back to this message</Button></footer>
    {running && <p className="ch-dim">Stop the reply first.</p>}
  </>
}
function Context({ session }: { session: Session }) {
  const u = contextUse(session.messages), by = new Map<string, { m: Message; total: number; n: number }>()
  for (const m of session.messages) if (m.tokens?.total) { const k = m.modelKey ?? '', o = by.get(k); by.set(k, { m, total: (o?.total ?? 0) + m.tokens.total, n: (o?.n ?? 0) + 1 }) }
  const rows = [...by.values()], p = u ? Math.min(100, Math.round((u.used / u.size) * 100)) : 0
  return <div className="ch-ctx">
    {u && <><p><b className="ch-num">{p}%</b> of the AI's memory for one session is in use: {compact(u.used)} of {compact(u.size)} tokens.</p><div className={cx('ch-ctx-bar', p > 80 && 'is-high')} role="meter" aria-label="Memory in use" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}><i style={{ transform: `scaleX(${p / 100})` }} /></div></>}
    {rows.length > 0 && <table><thead><tr><th>AI</th><th>Replies</th><th>Tokens</th></tr></thead><tbody>{rows.map(r => <tr key={r.m.modelKey}><td>{r.m.brand && <Logo brand={r.m.brand} size={14} />}{r.m.modelName}</td><td>{r.n}</td><td>{r.total.toLocaleString()}</td></tr>)}</tbody></table>}
    <footer className="ch-dlg-foot"><span className="ch-grow" /><Button onClick={() => { show(null); useStore.getState().setView('usage') }}>All usage and limits</Button><Button variant="primary" onClick={() => { show(null); void compactSession() }}>Compact now</Button></footer>
  </div>
}
const TITLE = { resume: 'Open an earlier session', help: 'Commands', effort: 'Thinking level', permissions: 'Permissions', context: 'This session', rewind: 'Go back' }
export function CommandDialogs({ checkpoints }: { checkpoints: Checkpoint[] }) {
  const d = useCommandDialog(s => s.d), session = useStore(s => s.session), model = useStore(s => s.models.find(m => m.key === s.modelKey)), effort = useStore(s => s.effort), { access } = useAccess()
  const close = () => show(null)
  return (
    <Dialog open={!!d} onClose={close} title={d ? TITLE[d.kind] : ''} width={d?.kind === 'resume' || d?.kind === 'help' || d?.kind === 'rewind' ? 560 : 420}>
      {d?.kind === 'resume' && <Resume first={d.q} />}
      {d?.kind === 'help' && <Help first={d.q} own={d.own ?? []} live={d.live ?? []} />}
      {d?.kind === 'effort' && model && <EffortSlider brand={model.brand} autoFocus efforts={model.efforts} value={effort ?? model.defaultEffort ?? model.efforts[0]} onChange={e => useStore.getState().selectModel(model.key, e)} />}
      {d?.kind === 'permissions' && <><ModeList value={access} onPick={a => { close(); void setAccess(a) }} /><footer className="ch-dlg-foot"><span className="ch-dim">Rules are checked before the mode.</span><span className="ch-grow" /><Button onClick={() => { close(); openRules() }}>Permission rules</Button></footer></>}
      {d?.kind === 'context' && session && <Context session={session} />}
      {d?.kind === 'rewind' && session && <Rewind session={session} checkpoints={checkpoints} />}
    </Dialog>
  )
}
