import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type CSSProperties } from 'react'
import { ArrowUpCircle, Blocks, BookOpen, CodeXml, FolderOpen, Gauge, Keyboard, Monitor, Palette, Pencil, PlugZap, Plus, Search, ShieldCheck, Smartphone, SlidersHorizontal, Sparkle, TextQuote, Trash2, UserRound, type LucideIcon } from 'lucide-react'
import { api } from '../lib/api'
import { motion } from 'motion/react'
import { useStore } from '../lib/store'
import { AppIcon } from '../ui/Mark'
import { PhoneSettings } from '../phone/PhoneSettings'
import { openWelcome } from './Welcome'
import { checkUpdate, installUpdate, megabytes, useUpdate } from './update'
import type { AppInfo, Prompt, Settings as S, Space } from '../lib/types'
import { Button, confirm, cx, Dialog, IconButton, Kbd, Logo, Select, Spinner, Switch, TextArea, TextField } from '../ui'
import { SHORTCUTS } from './shortcuts'
import { Appearance } from './settings/Appearance'
import { Capabilities } from './settings/Capabilities'
import { Code } from './settings/Code'
import { change, Field, INDEX, TAB_NAME, useAutosave } from './settings/common'
import { Permissions } from './settings/Permissions'
import { Profile } from './settings/Profile'
import { closeSettings, leaveSettings, openSettings, useShell, type SettingsTab } from './state'
import './settings.css'

const ExtensionsView = lazy(() => import('../tools/ExtensionsView'))
const UsageView = lazy(() => import('../tools/UsageView')), Connections = lazy(() => import('./Connections'))
const EMBED: Partial<Record<SettingsTab, ComponentType>> = { plugins: ExtensionsView, usage: UsageView, connections: Connections }
const GROUPS: [string, [SettingsTab, LucideIcon, string][]][] = [
  ['You', [['profile', UserRound, '#5b8dff'], ['connections', PlugZap, '#37b679'], ['usage', Gauge, '#e0a33c']]],
  ['Look and behaviour', [['appearance', Palette, '#d873b4'], ['defaults', SlidersHorizontal, '#6d7dff'], ['permissions', ShieldCheck, '#2fb8a6'], ['capabilities', Sparkle, '#9b6bff'], ['memory', BookOpen, '#c98a4b'], ['prompts', TextQuote, '#4da3ff']]],
  ['Projects', [['plugins', Blocks, '#ef8a4c'], ['code', CodeXml, '#7a8794']]],
  ['App', [['phone', Smartphone, '#37b679'], ['shortcuts', Keyboard, '#7a8794'], ['updates', Monitor, '#4f9dbf']]],
]
/** One line below the title, so a page says what it is for. */
const ABOUT: Partial<Record<SettingsTab, string>> = {
  appearance: 'Colours, text, motion and how chats look.', defaults: 'Which AI starts, how it answers and when you hear from it.', permissions: 'What AIs may do in your projects without asking.', capabilities: 'What your AIs can use. Each switch applies to every AI from the next message on.',
  memory: 'Notes your AIs can read and add to.', prompts: 'Texts you use often, one click away in the message box.', code: 'Instructions and tools for work in projects.', phone: 'Your chats on your phone, over your own Wi-Fi.', shortcuts: 'Everything you can do from the keyboard.', updates: 'Version, updates and where your data is.',
}
const st = () => useStore.getState(), patch = change

export function ModelSelect({ space, s }: { space: Space; s: S }) {
  const models = useStore(x => x.models), key = space === 'chat' ? s.defaultModelChat : s.defaultModelCode
  if (!models.length) return <span className="sh-muted"><Spinner size={13} /> Loading the AIs</span>
  return <Select label={`Default AI for ${space}`} value={models.some(m => m.key === key) ? key : null} placeholder="Choose an AI" onChange={v => void patch(space === 'chat' ? { defaultModelChat: v } : { defaultModelCode: v })} options={models.map(m => ({ value: m.key, label: m.name, icon: <Logo brand={m.brand} />, hint: `${m.company}, through ${m.provider === 'opencode' ? 'OpenCode' : 'Antigravity'}` }))} />
}
function Defaults({ s }: { s: S }) {
  const ci = useAutosave(s.customInstructions, v => void patch({ customInstructions: v }))
  return (
    <>
      <Field title="AI for new chats"><ModelSelect space="chat" s={s} /></Field>
      <div className="sh-field" data-set="Instructions for every AI"><TextArea label="Instructions for every AI" hint="Sent with each new message, in both spaces." rows={5} placeholder="For example: answer in plain English and keep it short." {...ci} /></div>
      <Field title="When an AI reaches its limit" note="Another connected AI can go on with the same chat. By itself it never picks one of your own API keys, as those cost money."><Select label="When an AI reaches its limit" value={s.limitSwitch ?? 'ask'} options={[{ value: 'ask', label: 'Offer another AI' }, { value: 'auto', label: 'Switch by itself' }, { value: 'off', label: 'Do nothing' }]} onChange={limitSwitch => patch({ limitSwitch })} /></Field>
      <Field title="Replies at the same time" note="In one chat. Messages you send while the AI is busy wait in a queue; with more than one, that many are answered side by side."><Select label="Replies at the same time" value={String(s.maxConcurrentRequests)} options={['1', '2', '3', '4'].map(v => ({ value: v, label: v }))} onChange={v => void patch({ maxConcurrentRequests: Number(v) })} /></Field>
      <Field title="Sound when a reply finishes" note="Plays a soft sound if you are in another window."><Switch label="Sound when a reply finishes" checked={s.notifyOnDone} onChange={notifyOnDone => void patch({ notifyOnDone })} /></Field>
    </>
  )
}

function Memory({ s }: { s: S }) {
  return (
    <>
      <Field title="Let AIs use the vault" note="They read the notes that fit your question and can save new ones. Each project has its own vault; chats share a personal one."><Switch label="Let AIs use the vault" checked={s.memoryEnabled} onChange={memoryEnabled => void patch({ memoryEnabled })} /></Field>
      <Field title="Where notes are kept" note={<span className="sh-path selectable">{s.vaultRoot}</span>}><Button icon={<FolderOpen size={15} />} onClick={() => void st().guard(() => api.revealPath(s.vaultRoot))}>Show folder</Button></Field>
      <Field title="Your notes" note="Plain Markdown files. Read, edit and link them in the vault."><Button icon={<BookOpen size={15} />} onClick={() => leaveSettings('vault')}>Open vault</Button></Field>
    </>
  )
}

function Prompts({ s }: { s: S }) {
  const [edit, setEdit] = useState<Prompt | null>(null), last = useRef<Prompt | null>(null); if (edit) last.current = edit
  const e = edit ?? last.current, name = e?.name.trim() ?? '', taken = !!e && s.prompts.some(p => p.id !== e.id && p.name.toLowerCase() === name.toLowerCase()), isNew = !!e && !s.prompts.some(p => p.id === e.id)
  const save = async () => { if (!edit || !name || taken || !edit.text.trim()) return; const p = { ...edit, name }; await patch({ prompts: isNew ? [...s.prompts, p] : s.prompts.map(x => (x.id === p.id ? p : x)) }); setEdit(null) }
  const add = <Button icon={<Plus size={15} />} onClick={() => setEdit({ id: crypto.randomUUID(), name: '', text: '' })}>New prompt</Button>
  return (
    <>
      <div className="sh-set-top"><p className="sh-muted">Text you use often. Type / in the message box, or search for it with Ctrl+K.</p>{s.prompts.length > 0 && add}</div>
      {s.prompts.length ? (
        <ul className="sh-prompts">{s.prompts.map(p => (
          <li key={p.id}><button type="button" className="sh-prompt" onClick={() => setEdit(p)}><b>{p.name}</b><span>{p.text}</span></button>
            <IconButton label={`Edit ${p.name}`} onClick={() => setEdit(p)}><Pencil size={15} /></IconButton>
            <IconButton label={`Delete ${p.name}`} onClick={async () => { if (await confirm({ title: `Delete “${p.name}”?`, body: 'The saved text will be gone for good.', action: 'Delete prompt', danger: true })) await patch({ prompts: st().settings!.prompts.filter(x => x.id !== p.id) }) }}><Trash2 size={15} /></IconButton></li>
        ))}</ul>
      ) : <div className="sh-blank"><TextQuote size={20} /><p>No saved prompts yet.</p>{add}</div>}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={isNew ? 'New prompt' : 'Edit prompt'} width={520} footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" disabled={!name || taken || !e?.text.trim()} onClick={() => void save()}>Save prompt</Button></>}>
        {e && <div className="sh-form"><TextField label="Name" value={e.name} maxLength={40} error={taken ? 'Another prompt has this name.' : undefined} onChange={x => setEdit({ ...e, name: x.target.value })} /><TextArea label="Text" rows={7} value={e.text} onChange={x => setEdit({ ...e, text: x.target.value })} /></div>}
      </Dialog>
    </>
  )
}

/** Newer versions, published on GitHub. */
function NewVersion() {
  const { found, state, progress, checked } = useUpdate(), loading = state === 'loading'
  return (<>
    <Field title="Setup questions" note="Name, look, animations and your first AI, one after the other."><Button onClick={() => { closeSettings(); openWelcome() }}>Open again</Button></Field>
    <Field title="Updates" note={loading ? `Downloading ${Math.round(progress * 100)}%. The setup opens when it is done.` : found ? <>Conjunct {found.version} is out ({megabytes(found.size)}).{found.notes && <span className="sh-notes selectable">{found.notes}</span>}</> : checked ? 'You have the newest version.' : 'Conjunct looks for new versions on GitHub. Nothing about you is sent.'}>
      {found ? <Button variant="primary" loading={loading} icon={<ArrowUpCircle size={15} />} onClick={() => void installUpdate()}>Update</Button> : <Button loading={state === 'checking'} onClick={() => void checkUpdate(true)}>Check for updates</Button>}
    </Field>
  </>)
}

function Updates() {
  const [info, setInfo] = useState<AppInfo | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), replying = useStore(s => Object.values(s.busy).some(Boolean)), useRust = useStore(s => s.settings?.useRustCore ?? true)
  const load = () => { setErr(''); api.appInfo().then(setInfo, e => setErr(String(e))) }
  useEffect(load, [])
  const update = async () => {
    const ok = await confirm({ title: 'Rebuild Conjunct?', action: 'Rebuild', body: <>A console window opens and builds the app from <span className="sh-path selectable">{info?.sourceDir}</span>. This can take several minutes and you can keep working. When the build succeeds, Conjunct closes and opens again; if it fails, nothing changes.{replying && ' Replies still running at that moment will stop.'} Your sessions, notes and settings stay.</> })
    if (!ok) return
    setBusy(true); await st().guard(async () => { await api.appUpdate(); st().toast('The update is building in its own window.', 'ok') }); setBusy(false); load()
  }
  if (err) return <div className="sh-blank" role="alert"><p>{err}</p><Button onClick={load}>Try again</Button></div>
  if (!info) return <p className="sh-muted"><Spinner size={13} /> Checking this version</p>
  return (
    <>
      <div className="sh-version"><AppIcon size={56} /><div><h3>Conjunct {info.version}</h3><p>Built {new Date(info.builtAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })}</p></div>
        {info.sourceDir && <Button variant={info.sourceNewer ? 'primary' : 'soft'} loading={busy} icon={<ArrowUpCircle size={15} />} onClick={() => void update()}>Rebuild</Button>}
        <p className={cx('sh-version-note', info.sourceNewer && 'is-new')}>{!info.sourceDir ? 'Updates keep your chats and settings.' : info.sourceNewer ? 'Source is newer: files changed after this version was built.' : 'This is the newest version of the source.'}</p>
      </div>
      <NewVersion />
      <Field title="Your data" note={<span className="sh-path selectable">{info.dataDir}</span>}><Button icon={<FolderOpen size={15} />} onClick={() => void st().guard(() => api.revealPath(info.dataDir))}>Show folder</Button></Field>
      <Field title="Rust core" note="Runs the message queue, presets and Review changes. Switch it off only if one of them misbehaves: the older built-in version then does the same work with the same files."><Switch label="Rust core" checked={useRust} onChange={useRustCore => void patch({ useRustCore })} /></Field>
      {info.sourceDir && <Field title="Source" note={<span className="sh-path selectable">{info.sourceDir}</span>}><Button icon={<FolderOpen size={15} />} onClick={() => void st().guard(() => api.revealPath(info.sourceDir!))}>Show folder</Button></Field>}
    </>
  )
}

const norm = (t: string) => t.toLowerCase()
export default function Settings() {
  const s = useStore(x => x.settings), tab = useShell(x => x.settingsTab), focus = useShell(x => x.settingsFocus), [q, setQ] = useState(''), words = norm(q).split(/\s+/).filter(Boolean)
  const hits = words.length ? INDEX.filter(([id, title, more]) => { const hay = norm(`${title} ${more} ${TAB_NAME[id]}`); return words.every(w => hay.includes(w)) }) : []
  // Arriving from a search: bring the setting into view and mark it for a moment.
  useEffect(() => {
    if (!focus) return
    const id = requestAnimationFrame(() => {
      const el = [...document.querySelectorAll<HTMLElement>('.sh-panel [data-set]')].find(x => x.dataset.set === focus.title)
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.remove('is-found'); void el.offsetWidth; el.classList.add('is-found') }
      useShell.setState({ settingsFocus: null })
    })
    return () => cancelAnimationFrame(id)
  }, [focus, tab])
  const Embed = EMBED[tab]
  if (!s) return null
  return (
    <div className="sh-settings">
      <nav className="sh-tabs" aria-label="Settings">
        <div className="sh-search"><Search size={15} /><input aria-label="Search settings" placeholder="Search" value={q} spellCheck={false} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && hits[0]) openSettings(hits[0][0], hits[0][1]) }} /></div>
        {words.length ? (hits.length ? hits.map(([id, title]) => <button key={id + title} type="button" className="is-hit" onClick={() => openSettings(id, title)}><span>{title}<small>{TAB_NAME[id]}</small></span></button>) : <p className="sh-none">No setting matches “{q.trim()}”.</p>)
          : GROUPS.map(([name, g]) => <div key={name} className="sh-tab-group" role="group" aria-label={name}><h2 aria-hidden>{name}</h2>{g.map(([id, Icon, tint]) => <button key={id} type="button" data-autofocus={id === tab || undefined} aria-current={id === tab || undefined} className={cx(id === tab && 'is-active')} onClick={() => useShell.setState({ settingsTab: id })}>{id === tab && <motion.i layoutId="sh-tab-on" className="sh-tab-on" transition={{ type: 'spring', stiffness: 520, damping: 40 }} aria-hidden />}<em style={{ '--tint': tint } as CSSProperties} aria-hidden><Icon size={14} /></em><span>{TAB_NAME[id]}</span></button>)}</div>)}
      </nav>
      {Embed ? <div className="sh-embed"><Suspense fallback={<div className="sh-waiting"><Spinner size={18} label="Opening" /></div>}><Embed /></Suspense></div>
        : <div className="sh-settings-body"><section key={tab} className="sh-panel" aria-labelledby="sh-tab"><h1 id="sh-tab" className={cx(tab === 'profile' && 'sr-only')}>{TAB_NAME[tab]}</h1>
          {ABOUT[tab] && <p className="sh-lead">{ABOUT[tab]}</p>}
          {tab === 'profile' ? <Profile s={s} /> : tab === 'appearance' ? <Appearance s={s} /> : tab === 'defaults' ? <Defaults s={s} /> : tab === 'permissions' ? <Permissions s={s} /> : tab === 'capabilities' ? <Capabilities s={s} /> : tab === 'memory' ? <Memory s={s} /> : tab === 'prompts' ? <Prompts s={s} /> : tab === 'code' ? <Code s={s} /> : tab === 'phone' ? <PhoneSettings /> : tab === 'shortcuts' ? <dl className="sh-keys">{SHORTCUTS.map(([k, w]) => <div key={k}><dt>{w}</dt><dd><Kbd>{k}</Kbd></dd></div>)}</dl> : <Updates />}
        </section></div>}
    </div>
  )
}
