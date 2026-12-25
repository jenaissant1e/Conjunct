import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, Bookmark, BookOpen, ChevronDown, File, FilePlus2, Flag, Folder, FolderOpen, GitFork, Columns2, Paperclip, Plus, SlidersHorizontal, Square, X, MessageSquareLock } from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as pickFiles } from '@tauri-apps/plugin-dialog'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Attachment, Brand, Message, NoteMeta, Skill, SlashCommand } from '../lib/types'
import { Button, cx, IconButton, Kbd, Logo, Menu, Popover, Tooltip } from '../ui'
import { chooseFolder } from '../code/folder'
import { useLayer } from '../ui/layers'
import { continueInCode } from './handover'
import { BestTip } from '../rankings/BestTip'
import { askFull, currentAccess, MODE_ICON, ModeList, useAccess } from './access'
import { askGoal, CommandDialogs, cycleAccess, liveCommands, openRules, runCommand, setAccess, setGoal, useCommandDialog, useLiveCommands } from './commands'
import { confirmFull, draftKey, keepThumb, projectFiles, rootOf, sendMessage, setDraft, useCheckpoints, useDraft, useLocal } from './local'
import { COMMANDS, findCommand, ownCommands, parseCommand, type Command } from './logic/commands'
import { modeOf } from './logic/access'
import { SOURCE } from './logic/models'
import { contextUse } from './logic/compaction'
import { compact, mergeAttachments, textOf } from './logic/parts'
import { enqueue, halt } from './queue'
import { rank, replaceTrigger, triggerAt } from './logic/triggers'
import { AttachmentView } from './MessageView'
import { DuoPicker } from './Duo'
import { PersonaPicker } from '../agents/PersonaPicker'
import { ModelPicker } from './ModelPicker'
import { RulesPicker } from './RulesPicker'
import { AgentPicker } from './AgentPicker'
import { ProjectSwitch } from '../code/Projects'
import { setLook, useLook } from './work'

const base64 = (f: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => no(r.error); r.readAsDataURL(f) })
const MAX = 20 * 1048576

/* ---------- permission mode ---------- */
/** Chats have no permission mode, because their AIs can't touch files. Says so, and offers the way to a session that can. */
function ChatOnly() {
  const busy = useStore(s => !!s.session && !!s.busy[s.session.id])
  return <Popover side="top" className="ch-access" label="What the AI may do" trigger={<button type="button" className="ch-tool-btn ch-mode" aria-label="Chat only. What the AI may do" title="What the AI may do"><MessageSquareLock size={14} aria-hidden /><span>Chat only</span><ChevronDown size={12} aria-hidden /></button>}>
    {close => <div className="ch-chatonly"><b>This AI can only talk</b><p>In a chat it can't open or change files or run commands. In Code you choose what it may do: plan only, ask first, edit files, or full access.</p><Button variant="primary" size="s" disabled={busy} onClick={() => { close(); continueInCode() }}>Continue in Code</Button>{busy && <small>Wait until this reply is finished.</small>}</div>}
  </Popover>
}
function ModePicker() {
  const { access } = useAccess(), Icon = MODE_ICON[access], label = modeOf(access).label
  return <>
    <Popover side="top" className="ch-access" label="Permission mode" trigger={<button type="button" className={cx('ch-tool-btn ch-mode', access === 'full' && 'is-full')} aria-label={`Permission mode: ${label}. Change`} title="Permission mode (Shift+Tab)"><Icon size={14} aria-hidden /><span>{label}</span><ChevronDown size={12} aria-hidden /></button>}>
      {close => <div className="ui-list"><ModeList value={access} onPick={a => { close(); void setAccess(a) }} /><div className="ch-access-foot"><span><Kbd>Shift+Tab</Kbd> changes the mode</span><button type="button" className="ch-link" onClick={() => { close(); openRules() }}>Permission rules</button></div></div>}
    </Popover>
    <span className="sr-only" role="status">{`Mode: ${label}`}</span>
  </>
}

/* ---------- context meter ---------- */
function ContextMeter({ messages }: { messages: Message[] }) {
  const u = useMemo(() => contextUse(messages), [messages])
  if (!u) return null
  const p = Math.min(1, u.used / u.size), c = 2 * Math.PI * 6
  return (
    <Tooltip label={<>{Math.round(p * 100)}% of this AI's memory for one chat is used ({compact(u.used)} of {compact(u.size)} tokens).{p > .8 ? ' Click to compact it.' : ' Click for details.'}</>}>
      <button type="button" className={cx('ch-meter', p > .8 && 'is-high')} aria-label={`Chat memory used: ${Math.round(p * 100)}%`} onClick={() => useCommandDialog.setState({ d: { kind: 'context' } })}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><circle cx="8" cy="8" r="6" /><circle cx="8" cy="8" r="6" strokeDasharray={`${c * p} ${c}`} transform="rotate(-90 8 8)" /></svg><span className="ch-num">{Math.round(p * 100)}%</span>
      </button>
    </Tooltip>
  )
}

/* ---------- "@" and "/" menu ---------- */
interface Item { id: string; group: string; icon: ReactNode; label: string; hint?: string; alias?: string[]; brand?: Brand; run: () => void }
let lastDraft = 0
/** Stops the reply and waits until it has really ended. */
const stopReply = async (id: string) => (await halt(id)) && useStore.getState().session?.id === id
const SENDS = new Set<Command['id']>(['plan', 'review', 'init', 'compact', 'rewind'])

/** Under the message box of a new chat: work in a folder instead. What you typed comes along. */
function PlacePicker() {
  const projects = useStore(s => s.projects)
  const toCode = () => { const l = useLocal.getState().drafts, d = l['new:chat']; if (d && (d.text || d.attachments.length)) { setDraft('new:code', d); setDraft('new:chat', { text: '', attachments: [] }) } useStore.getState().newSession('code') }
  return <Menu label="Project or folder" trigger={<button type="button" className="ch-tool-btn">Project or folder<ChevronDown size={13} aria-hidden /></button>} items={[
    ...projects.slice(0, 7).map(p => ({ label: p.name, icon: <Folder size={15} />, onSelect: () => void useStore.getState().openProject(p.path).then(() => { if (useStore.getState().project?.path === p.path) toCode() }) })),
    ...(projects.length ? ['sep' as const] : []), { label: 'Choose a folder', icon: <FolderOpen size={15} />, onSelect: () => void chooseFolder().then(ok => { if (ok) toCode() }) },
  ]} />
}

export function Composer({ placeholder, autoFocus = true, home }: { placeholder?: string; autoFocus?: boolean; home?: boolean }) {
  const session = useStore(s => s.session), space = useStore(s => s.space), project = useStore(s => s.project), view = useStore(s => s.view)
  const busy = useStore(s => !!(s.session && s.busy[s.session.id]) || !!(s.duo && s.busy[s.duo.id])), model = useStore(s => s.models.find(m => m.key === s.modelKey)), pushed = useStore(s => s.composerDraft), prompts = useStore(s => s.settings?.prompts)
  const worktree = useStore(s => s.useWorktree), newGoal = useLocal(s => s.newGoal), goal = session ? session.goal : newGoal
  const key = draftKey(session, space), { text, attachments } = useDraft(key), code = space === 'code', root = code ? rootOf(session, project) : null, vault = code ? session?.project ?? project?.path ?? '' : ''
  const area = useRef<HTMLTextAreaElement>(null), box = useRef<HTMLDivElement>(null), menuBox = useRef<HTMLDivElement>(null), caretTo = useRef<number | null>(null)
  const [caret, setCaret] = useState(0), [shut, setShut] = useState<string | null>(null), [hot, setHot] = useState(0), [over, setOver] = useState(false), [hint, setHint] = useState(''), [isRepo, setRepo] = useState(false)
  const [files, setFiles] = useState<string[]>([]), [notes, setNotes] = useState<NoteMeta[]>([]), [skills, setSkills] = useState<Skill[]>([]), [loading, setLoading] = useState(false)
  const { note } = useAccess(), redirect = useLocal(s => busy && s.redirect === session?.id), ready = !!text.trim() || attachments.length > 0, stops = busy && !ready
  const st = useStore.getState, tools = useLook(x => x.tools), fresh = useLocal(x => x.newPersona), set = !!(session ? session.persona || session.agent : fresh) || (!session && worktree)   // set: something in the hidden tools is switched on

  const setText = useCallback((t: string) => setDraft(key, { text: t }), [key])
  const attach = useCallback((l: Attachment[]) => { if (l.length) setDraft(key, { attachments: mergeAttachments(useLocal.getState().drafts[key]?.attachments ?? [], l) }) }, [key])
  const attachPaths = useCallback((paths: string[]) => st().guard(async () => attach(await api.attachmentsInspect(paths))), [attach, st])
  const attachBlobs = useCallback(async (l: File[]) => {
    for (const f of l) {
      if (f.size > MAX) { st().toast(`${f.name} is larger than 20 MB.`, 'error'); continue }
      await st().guard(async () => {
        const name = f.name && f.name !== 'image.png' ? f.name : `Pasted picture ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/:/g, '.')}.png`
        const a = await api.attachmentPaste(name, await base64(f))
        if (a.kind === 'image') keepThumb(a.path, f)
        attach([a])
      })
    }
  }, [attach, st])

  // Grow with the text.
  useLayoutEffect(() => {
    const el = area.current; if (!el) return
    el.style.height = '0'; el.style.height = `${Math.min(el.scrollHeight, Math.max(160, innerHeight * .38))}px`
    if (caretTo.current !== null) { el.setSelectionRange(caretTo.current, caretTo.current); setCaret(caretTo.current); caretTo.current = null }
  }, [text])
  useEffect(() => { if (autoFocus && !document.querySelector('[role=dialog]')) area.current?.focus({ preventScroll: true }) }, [key, autoFocus])
  // Text pushed from elsewhere (a file selection, an artifact change) joins what is already written.
  useEffect(() => {
    if (!pushed || pushed.nonce === lastDraft) return
    lastDraft = pushed.nonce
    const old = useLocal.getState().drafts[key]?.text ?? '', next = old.trim() ? `${old.replace(/\s+$/, '')}\n\n${pushed.text}` : pushed.text
    caretTo.current = next.length; setText(next); area.current?.focus()
  }, [pushed, key, setText])
  useEffect(() => { setHint('') }, [text, busy])
  useEffect(() => { if (!busy && session && useLocal.getState().redirect === session.id) useLocal.setState({ redirect: null }) }, [busy, session?.id])
  useEffect(() => {
    if (!code || session || !project) return setRepo(false)
    let on = true; api.gitStatus(project.path).then(g => on && setRepo(g.isRepo), () => on && setRepo(false)); return () => { on = false }
  }, [code, !session, project?.path])
  // Files dropped on the window. Tauri reports real paths; a browser gives file contents.
  useEffect(() => {
    if (!isTauri()) return
    let on = true, off: (() => void) | undefined
    getCurrentWebview().onDragDropEvent(e => {
      if (e.payload.type === 'enter') setOver(e.payload.paths.length > 0)
      else if (e.payload.type === 'leave') setOver(false)
      else if (e.payload.type === 'drop') {
        setOver(false)
        // The Code panels take their own drops (opening a folder), so those must not become attachments.
        const k = devicePixelRatio || 1, at = document.elementFromPoint(e.payload.position.x / k, e.payload.position.y / k)
        if (!at?.closest('.cd-side, .cd-files, .cd-strip')) void attachPaths(e.payload.paths)
      }
    }).then(f => { if (on) off = f; else f() }, () => {})
    return () => { on = false; off?.() }
  }, [attachPaths])
  useEffect(() => {
    if (isTauri()) return
    let depth = 0
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent) => { if (has(e)) { depth++; setOver(true) } }, leave = (e: DragEvent) => { if (has(e) && --depth <= 0) { depth = 0; setOver(false) } }
    const move = (e: DragEvent) => { if (has(e)) e.preventDefault() }, drop = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); depth = 0; setOver(false); void attachBlobs([...(e.dataTransfer?.files ?? [])]) }
    addEventListener('dragenter', enter); addEventListener('dragleave', leave); addEventListener('dragover', move); addEventListener('drop', drop)
    return () => { removeEventListener('dragenter', enter); removeEventListener('dragleave', leave); removeEventListener('dragover', move); removeEventListener('drop', drop) }
  }, [attachBlobs])

  // The AI's program starts when typing begins, not with the app: an unused one costs 100 to 200 MB.
  const typing = !!text.trim(), warmFor = model?.provider
  useEffect(() => { if (typing && warmFor) void api.engineWarm(warmFor, code ? 'code' : 'chat').catch(() => {}) }, [typing, warmFor, code])
  const skillsOn = useStore(s => s.settings?.capabilities?.skills !== false)
  /* menu */
  const trig = triggerAt(text, caret), trigId = trig ? `${trig.kind}${trig.start}` : null, wanted = trig && trigId !== shut ? trig : null
  useEffect(() => { if (!trigId) setShut(null) }, [trigId])
  const kind = wanted?.kind
  useEffect(() => {
    if (!skillsOn) return setSkills([])
    let on = true; api.skillsList(root ?? undefined).then(l => on && setSkills(l.filter(x => x.enabled)), () => on && setSkills([])); return () => { on = false }
  }, [root, skillsOn, kind === '/'])
  const live = useLiveCommands(model?.provider, code ? root ?? undefined : undefined, kind === '/'), checkpoints = useCheckpoints(session?.id), msgs = session?.messages
  const own = useMemo(() => {
    const l = msgs ?? [], answered = l.some(m => m.role === 'assistant' && textOf(m))
    return ownCommands({ code, session: !!session, messages: l.length > 0, answered, project: !!root, efforts: !!model?.efforts.length, checkpoints: checkpoints.length > 0, figures: l.some(m => m.usage?.size || m.tokens?.total) }, live, skills.map(k => k.command))
  }, [code, !session, kind, busy, root, model, checkpoints, live, skills])
  const run = async (c: Command, args: string) => { const back = await runCommand(c, args, { own, live, checkpoints, attach: () => void choose() }); if (back) { caretTo.current = back.length; setText(back); area.current?.focus() } }
  useEffect(() => {
    if (!kind) return
    let on = true
    if (kind === '@') {
      setLoading(true)
      const jobs = [api.vaultList(vault).then(l => on && setNotes(l), () => on && setNotes([]))]
      if (root) jobs.push(projectFiles(root).then(l => on && setFiles(l), () => on && setFiles([]))); else setFiles([])
      void Promise.allSettled(jobs).then(() => on && setLoading(false))
    }
    return () => { on = false }
  }, [kind, root, vault])

  const insert = (s: string) => { if (!wanted) return; const r = replaceTrigger(text, wanted, s); caretTo.current = r.caret; if (r.text === text) setCaret(r.caret); setText(r.text); area.current?.focus() }
  const items = useMemo<Item[]>(() => {
    if (!wanted) return []
    const q = wanted.query
    if (wanted.kind === '@') return [
      ...rank(files, q, f => f, 8).map(f => ({ id: `f${f}`, group: 'Files', icon: <File size={14} />, label: f.split(/[\\/]/).pop()!, hint: f, run: () => insert(`@${/\s/.test(f) ? `"${f}"` : f}`) })),
      ...rank(notes, q, n => n.title, files.length ? 5 : 8).map(n => ({ id: `n${n.id}`, group: 'Vault notes', icon: <BookOpen size={14} />, label: n.title, hint: 'Attached to your message', run: () => {
        insert(''); void st().guard(async () => { const v = await api.vaultInfo(vault); attach(await api.attachmentsInspect([`${v.path.replace(/[\\/]$/, '')}\\${n.id.replace(/\//g, '\\')}`])) })
      } })),
    ]
    const engine: Item[] = live.map(c => ({ id: `e${c.name}`, group: SOURCE[c.provider], brand: c.provider, icon: <Logo brand={c.provider} size={14} />, label: `/${c.name}`, hint: c.description, run: () => insert(`/${c.name} `) }))
    const mine: Item[] = own.map(c => ({ id: `c${c.id}`, group: 'Conjunct', icon: null, label: `/${c.name}`, alias: c.aliases, hint: c.text, run: () => { if (c.typed) insert(`/${c.name} `); else { insert(''); void run(c, '') } } }))
    const saved: Item[] = (prompts ?? []).map(p => ({ id: `p${p.id}`, group: 'Saved prompts', icon: <Bookmark size={14} />, label: p.name, hint: p.text.slice(0, 90), run: () => insert(p.text) }))
    const know: Item[] = skills.filter((k, i) => !live.some(c => { const n = c.name.toLowerCase(); return n === k.command || (n === k.name.toLowerCase() && skills.findIndex(x => x.name === k.name) === i) })).map(k => ({ id: `s${k.id}`, group: 'Skills', icon: <FilePlus2 size={14} />, label: `/${k.command}`, hint: k.description, run: () => insert(`/${k.command} `) }))
    const all = [...engine, ...mine, ...saved, ...know]
    if (!q) return all
    // Best match first, but groups stay together.
    const hits = rank(all, q, i => i.label.replace(/^\//, ''), 40), extra = all.filter(i => !hits.includes(i) && i.alias?.some(a => a.startsWith(q.toLowerCase()))), l = [...extra, ...hits], order = [...new Set(l.map(i => i.group))]
    return l.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
  }, [wanted?.kind, wanted?.query, wanted?.start, text, files, notes, skills, prompts, own, live, key])
  const menu = !!wanted && (items.length > 0 || (loading && wanted.kind === '@'))
  useEffect(() => setHot(0), [wanted?.query, wanted?.kind])
  useEffect(() => { menuBox.current?.querySelector('.is-hot')?.scrollIntoView({ block: 'nearest' }) }, [hot])
  useLayer(menu, () => setShut(trigId), () => [box.current])

  const choose = () => st().guard(async () => {
    if (!isTauri()) { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.onchange = () => void attachBlobs([...(i.files ?? [])]); i.click(); return }
    const r = await pickFiles({ multiple: true, title: 'Attach files' }); if (r?.length) await attachPaths(r)
  })
  const blind = attachments.some(a => a.kind === 'image') && model && !model.vision
  const send = async () => {
    const cmd = parseCommand(text), mineToo = cmd && COMMANDS.some(c => c.name === cmd.name || c.aliases?.includes(cmd.name))
    if (cmd && mineToo && !attachments.length) {
      // The engine's command of the same name wins, so its list must be known first; it may still be starting.
      const l = model && !live.length ? await Promise.race([liveCommands(model.provider, code ? root ?? undefined : undefined), new Promise<SlashCommand[]>(r => setTimeout(() => r([]), 2500))]) : live
      const c = l.some(x => x.name.toLowerCase() === cmd.name) ? null : findCommand(cmd.name, own)
      if (c && busy && SENDS.has(c.id)) return setHint('Wait for this reply to finish, or stop it first.')
      if (c) { setText(''); return void run(c, cmd.args) }
      if (!l.some(x => x.name.toLowerCase() === cmd.name) && !skills.some(k => k.command === cmd.name)) return setHint(`/${cmd.name} has nothing to work on here yet.`)
    }
    if (!ready) return
    if (busy && redirect && session && !(await stopReply(session.id))) return setHint('The reply did not stop yet. Try again in a moment.')
    const s = st().session, access = currentAccess()
    if (code && access === 'full' && !(s ? useLocal.getState().fullOk.includes(s.id) : useLocal.getState().newAccess === 'full')) { if (!(await askFull())) return; if (s) confirmFull(s.id); else useLocal.setState({ newAccess: 'full' }) }
    // A reply is still being written: this waits its turn, and the reply goes on undisturbed.
    if (busy && !redirect && s) { setDraft(key, { text: '', attachments: [] }); if (!(await enqueue(s.id, text.trim(), attachments)) && !useLocal.getState().drafts[key]) setDraft(key, { text, attachments }); return }
    await sendMessage(text.trim(), attachments)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Tab' && e.shiftKey && code && !e.ctrlKey && !e.altKey) { e.preventDefault(); if (!e.repeat) void cycleAccess(); return }
    if (menu && items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return setHot((hot + 1) % items.length) }
      if (e.key === 'ArrowUp') { e.preventDefault(); return setHot((hot - 1 + items.length) % items.length) }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); return items[Math.min(hot, items.length - 1)]?.run() }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
  }
  const lastAI = useMemo(() => { const l = session?.messages ?? []; for (let i = l.length - 1; i >= 0; i--) if (l[i].role === 'assistant') return l[i]; return undefined }, [session?.messages])
  const switched = !busy && model && lastAI?.modelKey && lastAI.modelKey !== model.key
  let group = ''
  return (
    <div className={cx('ch-composer', over && 'is-over')} ref={box}>
      <AnimatePresence>{menu && (
        <motion.div key="menu" className="ch-suggest" ref={menuBox} role="listbox" id="ch-suggest" aria-label={wanted!.kind === '@' ? 'Files and notes' : 'Commands'} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: .08 } }} transition={{ duration: .14 }}>
          {items.map((it, i) => { const head = it.group !== group; group = it.group; return (
            <div key={it.id} role="presentation">{head && <div className="ch-models-group">{it.brand && <Logo brand={it.brand} size={12} />}{it.group}</div>}
              <div role="option" id={`ch-s-${i}`} aria-selected={i === hot} className={cx('ui-item', i === hot && 'is-hot')} onPointerMove={() => i !== hot && setHot(i)} onPointerDown={e => e.preventDefault()} onClick={it.run}><span className="ui-item-icon">{it.icon}</span><span className="ch-sug-label">{it.label}</span>{it.hint && it.hint !== it.label && <span className="ch-sug-hint">{it.hint}</span>}</div></div>
          ) })}
          {!items.length && <p className="ch-models-none">Loading files</p>}
        </motion.div>
      )}</AnimatePresence>
      {(switched || blind || hint || redirect || (code && note)) && <p className="ch-notice" role="status">{hint || (redirect ? 'Denied. Say what to do instead; sending it stops the current reply.' : blind ? <>{model.name} cannot see pictures. <button type="button" className="ch-link" onClick={() => useStore.setState({ modelPickerOpen: true })}>Choose an AI that can</button></> : <>{switched && `${model!.name} will get the earlier conversation with your next message. `}{code && note}</>)}</p>}
      <BestTip text={text} />
      <div className="ch-box" onPointerDown={e => { if (e.target === e.currentTarget) { e.preventDefault(); area.current?.focus() } }}>
        {goal && <div className="ch-goal"><Flag size={13} aria-hidden /><button type="button" onClick={askGoal} title="Change the goal"><b>Goal</b> {goal}</button><IconButton size="s" label="Remove goal" onClick={() => setGoal('')}><X size={13} /></IconButton></div>}
        {attachments.length > 0 && <div className="ch-atts">{attachments.map(a => <AttachmentView key={a.path} a={a} onRemove={() => { setDraft(key, { attachments: attachments.filter(x => x !== a) }); area.current?.focus() }} />)}</div>}
        <textarea ref={area} rows={1} value={text} aria-label="Message" placeholder={redirect ? 'What should it do instead?' : placeholder ?? (code ? 'Describe what to build or change. @ adds files, / shows commands' : 'Ask anything. / shows commands')} spellCheck
          role="combobox" aria-expanded={menu} aria-controls="ch-suggest" aria-activedescendant={menu ? `ch-s-${hot}` : undefined} aria-autocomplete="list"
          onChange={e => { setText(e.target.value); setCaret(e.target.selectionStart) }} onSelect={e => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey}
          onPaste={e => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); void attachBlobs(f) } }} />
        <div className="ch-bar">
          <Menu label="Add" side="top" trigger={<IconButton label="Add files, prompts and more" tip="top"><Plus size={18} /></IconButton>} items={[
            { label: 'Attach files', icon: <Paperclip size={15} />, onSelect: () => void choose() }, { label: 'Compare AIs on one question', icon: <Columns2 size={15} />, onSelect: () => st().setView('compare') },
            ...(prompts?.length ? ['sep' as const, ...prompts.slice(0, 7).map(p => ({ label: p.name, icon: <Bookmark size={15} />, onSelect: () => st().draft(p.text) }))] : []),
          ]} />
          {code ? <ModePicker /> : <ChatOnly />}
          <Tooltip label={tools ? 'Fewer tools' : 'More tools'}><button type="button" className={cx('ch-tool-btn ch-more', tools && 'is-open')} aria-expanded={tools} aria-label={tools ? 'Hide tools' : 'Agents, rules and more'} onClick={() => setLook({ tools: !tools })}><SlidersHorizontal size={15} aria-hidden />{!tools && set && <i aria-hidden />}</button></Tooltip>
          {tools && <span className="ch-tools-in">
          <PersonaPicker />
          {code && !session && isRepo && <Tooltip label="The AI works on a separate copy of the project. You choose later whether to merge it."><button type="button" className={cx('ch-tool-btn', worktree && 'is-on')} aria-pressed={worktree} onClick={() => useStore.setState({ useWorktree: !worktree })}><GitFork size={14} aria-hidden /><span className="ch-hide-s">Separate copy</span></button></Tooltip>}
          {code && !home && root && model && <RulesPicker root={root} provider={model.provider} />}
          {code && !home && root && model?.provider === 'opencode' && <AgentPicker root={root} sessionId={session?.id} sessionAgent={session?.agent} />}
          </span>}
          <span className="ch-grow" />
          {session && view === 'session' && <ContextMeter messages={session.messages} />}
          {!home && <><ModelPicker visionOnly={!!blind} /><DuoPicker /></>}
          {busy && ready && <IconButton label="Stop the reply" tip="top" onClick={() => st().stop()}><Square size={12} fill="currentColor" /></IconButton>}
          <button type="button" className={cx('ch-send', stops && 'is-stop')} aria-label={stops ? 'Stop the reply' : busy && !redirect ? 'Add to the queue' : 'Send'} title={stops ? 'Stop (Esc)' : busy && !redirect ? 'Send after this reply (Enter)' : 'Send (Enter)'} disabled={!stops && !ready} onClick={() => (stops ? st().stop() : void send())}>
            <AnimatePresence mode="popLayout" initial={false}><motion.span key={stops ? 'stop' : 'send'} initial={{ scale: .4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: .4, opacity: 0 }} transition={{ type: 'spring', stiffness: 600, damping: 32 }}>{stops ? <Square size={12} fill="currentColor" /> : <ArrowUp size={17} strokeWidth={2.3} />}</motion.span></AnimatePresence>
          </button>
        </div>
      </div>
      {home && <div className="ch-under"><PlacePicker /><span className="ch-grow" /><ModelPicker visionOnly={!!blind} /><DuoPicker /></div>}
      {code && !home && !session && <div className="ch-under"><ProjectSwitch side="top" compact /></div>}
      <CommandDialogs checkpoints={checkpoints} />
      {over && <div className="ch-drop" aria-hidden><Paperclip size={18} />Drop to attach</div>}
    </div>
  )
}
