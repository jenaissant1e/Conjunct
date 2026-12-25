import './tools.css'
import { ArrowLeft, Blocks, BookText, CircleAlert, CircleCheck, ClipboardPaste, Eye, EyeOff, FolderPlus, MoreHorizontal, PencilLine, Plug, Plus, Search, Server, ShieldAlert, Trash2, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { McpServer, McpTest, Plugin, Skill } from '../lib/types'
import { Button, confirm, Dialog, Empty, IconButton, Menu, Segmented, Spinner, Switch, TextArea, TextField } from '../ui'
import { blankServer, buildSkill, joinArgs, parseMcpJson, parseSkill, same, serverProblem, SKILL_BODY, type SkillDoc, slug, splitArgs } from './ext'
import { Explore } from './Explore'
import { pickFolder } from './pick'
import { plural } from './usage'
const Editor = lazy(() => import('../vault/Editor'))

type Tab = 'all' | 'connectors' | 'skills' | 'folders' | 'servers'
type Start = 'new' | 'paste' | undefined
let lastTab: Tab = 'all'
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))
function useList<X>(get: () => Promise<X[]>, deps: unknown[] = []) {
  const [list, setList] = useState<X[] | null>(null), [error, setError] = useState('')
  const load = useCallback(async () => { try { setList(await get()); setError('') } catch (e) { setError(text(e)) } }, deps)
  useEffect(() => { void load(); addEventListener('focus', load); return () => removeEventListener('focus', load) }, [load])
  return { list, setList, error, load }
}

export default function ExtensionsView() {
  const [tab, set] = useState<Tab>(lastTab), [start, setStart] = useState<Start>(), [q, setQ] = useState('')
  const go = (t: Tab, s?: Start) => { lastTab = t; setStart(s); setQ(''); set(t) }, main = tab === 'all' || tab === 'connectors'
  return (
    <div className="tl"><div className="tl-page">
      <header className="tl-head"><div><h1>Plugins</h1><p>Connect your AIs to other services and teach them new things.</p></div></header>
      <div className="ex-bar">
        {main ? <TextField aria-label="Search plugins" placeholder="Search" icon={<Search size={15} />} value={q} onChange={e => setQ(e.target.value)} /> : tab === 'skills' ? <span className="tl-grow" /> : <><Button size="s" variant="ghost" icon={<ArrowLeft size={14} />} onClick={() => go('all')}>All plugins</Button><span className="tl-grow" /></>}
        <Segmented label="Kind" value={tab === 'servers' || tab === 'folders' ? 'connectors' : tab} onChange={t => go(t)} options={[{ value: 'all', label: 'All' }, { value: 'connectors', label: 'Connectors' }, { value: 'skills', label: 'Skills' }]} />
        <Menu label="Add" align="end" trigger={<Button variant="primary" icon={<Plus size={15} />}>Add</Button>} items={[{ label: 'New skill', icon: <BookText size={15} />, onSelect: () => go('skills', 'new') }, { label: 'MCP server', icon: <Server size={15} />, onSelect: () => go('servers', 'new') }, { label: 'Paste a setup', icon: <ClipboardPaste size={15} />, onSelect: () => go('servers', 'paste') }, { label: 'Plugin folder', icon: <FolderPlus size={15} />, onSelect: () => go('folders') }]} />
      </div>
      {main ? <Explore key={tab} q={q} only={tab} onTab={t => go(t)} /> : tab === 'skills' ? <Skills start={start} /> : tab === 'folders' ? <Plugins /> : <Servers start={start} />}
    </div></div>
  )
}
const State = ({ error, load, what }: { error: string; load(): void; what: string }) => error ? <Empty icon={<CircleAlert size={22} />} title={`${what} couldn't be loaded`} body={error} action={<Button onClick={load}>Try again</Button>} /> : <div className="tl-wait"><Spinner size={18} label={`Loading ${what.toLowerCase()}`} /></div>

/* ---------- Skills ---------- */
const SOURCES: { id: Skill['source']; title: string; note: string }[] = [{ id: 'yours', title: 'Yours', note: '' }, { id: 'project', title: 'From this project', note: 'Stored in the project folder' }, { id: 'plugin', title: 'From plugins', note: '' }, { id: 'claude', title: 'From Claude', note: 'Built in or installed there' }, { id: 'antigravity', title: 'From Antigravity', note: 'Built in or installed there' }, { id: 'opencode', title: 'From OpenCode', note: 'Installed there' }]
const isApp = (s: Skill['source']) => s === 'claude' || s === 'antigravity' || s === 'opencode'
function Skills({ start }: { start?: Start }) {
  const project = useStore(s => s.project?.path), guard = useStore(s => s.guard), { list, setList, error, load } = useList(() => api.skillsList(project), [project]), [edit, setEdit] = useState<Skill | 'new' | null>(start === 'new' ? 'new' : null)
  const flip = async (s: Skill, on: boolean) => { setList(l => l!.map(x => (x.id === s.id ? { ...x, enabled: on } : x))); if (!(await guard(async () => { await api.skillSetEnabled(s.id, on); return true }))) void load() }
  const flipAll = async (l: Skill[], on: boolean) => { const ids = new Set(l.map(s => s.id)); setList(x => x!.map(s => (ids.has(s.id) ? { ...s, enabled: on } : s))); if (!(await guard(async () => { for (const s of l) if (s.enabled !== on) await api.skillSetEnabled(s.id, on); return true }))) void load() }
  const remove = async (s: Skill) => { if (await confirm({ title: `Delete the skill "${s.name}"?`, body: 'Its folder is removed from this PC and your AIs stop using it.', action: 'Delete skill', danger: true }) && await guard(async () => { await api.skillDelete(s.id); return true })) void load() }
  const add = <Button variant="primary" icon={<Plus size={15} />} onClick={() => setEdit('new')}>New skill</Button>
  return (
    <>
      <div className="tl-intro"><p>A skill is a page of instructions your AIs follow when a request fits it. Type <code>/skill-name</code> in a message to ask for one by name.</p>{!!list?.length && add}</div>
      {!list ? <State error={error} load={load} what="Skills" /> : !list.length ? <Empty icon={<BookText size={22} />} title="No skills yet" body="Write down how you like something done once, and every AI can follow it." action={add} />
        : SOURCES.map(g => { const l = list.filter(s => s.source === g.id); return !!l.length && (
          <section key={g.id}><div className="tl-sec"><h2>{g.title}</h2>{g.note && <span>{g.note}</span>}{isApp(g.id) && l.length > 1 && <Button size="s" variant="ghost" onClick={() => void flipAll(l, !l.some(s => s.enabled))}>{l.some(s => s.enabled) ? 'Turn all off' : 'Turn all on'}</Button>}</div>
            <ul className="tl-rows">{l.map(s => <li key={s.id} className="tl-row"><button type="button" className="tl-main" onClick={() => setEdit(s)}><strong>{s.name}{s.command !== s.name.toLowerCase() && <code>/{s.command}</code>}</strong><span>{s.description || 'No description'}{s.plugin && ` (${s.plugin})`}</span></button>
              <Menu label={`${s.name} actions`} align="end" trigger={<IconButton label="More"><MoreHorizontal size={16} /></IconButton>} items={[{ label: s.source === 'yours' ? 'Edit' : 'Read', icon: s.source === 'yours' ? <PencilLine size={15} /> : <Eye size={15} />, onSelect: () => setEdit(s) }, { label: 'Show in Explorer', onSelect: () => void guard(() => api.revealPath(s.path)) }, ...(s.source === 'yours' ? ['sep' as const, { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove(s) }] : [])]} />
              <Switch label={`Use ${s.name}`} checked={s.enabled} onChange={on => void flip(s, on)} /></li>)}</ul></section>) })}
      <SkillDialog target={edit} taken={list ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load() }} />
    </>
  )
}
function SkillDialog({ target, taken, onClose, onSaved }: { target: Skill | 'new' | null; taken: Skill[]; onClose(): void; onSaved(): void }) {
  const [doc, setDoc] = useState<SkillDoc | null>(null), [first, setFirst] = useState(''), [error, setError] = useState(''), [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [open, setOpen] = useState<Skill | 'new' | null>(target)
  useEffect(() => {
    if (!target) return
    setOpen(target); setTried(false); setError(''); setDoc(null)
    const set = (d: SkillDoc) => { setDoc(d); setFirst(JSON.stringify(d)) }
    if (target === 'new') return set({ name: '', description: '', extra: '', body: SKILL_BODY })
    let live = true
    api.skillRead(target.id).then(t => { if (live) { const d = parseSkill(t); set({ ...d, name: d.name || target.name, description: d.description || target.description }) } }, e => { if (live) setError(text(e)) })
    return () => { live = false }
  }, [target])
  const mine = open === 'new' || open?.source === 'yours', id = open === 'new' ? null : open?.id ?? null
  const badName = !doc?.name.replace(/-+$/, '') ? 'Give the skill a short name.' : taken.some(s => s.id !== id && s.source === 'yours' && same(s.name, doc.name)) ? 'You already have a skill with this name.' : '', badText = !doc?.description.trim() ? 'Say when to use it. The AIs decide from this line.' : ''
  const close = async () => { if (mine && doc && JSON.stringify(doc) !== first && !(await confirm({ title: 'Discard your changes?', body: 'What you typed in this skill is not saved.', action: 'Discard', danger: true }))) return; onClose() }
  const save = async () => { setTried(true); if (!doc || badName || badText) return; setBusy(true); setError(''); try { await api.skillSave(id, buildSkill({ ...doc, name: doc.name.replace(/-+$/, '') })); onSaved() } catch (e) { setError(text(e)) } finally { setBusy(false) } }
  return (
    <Dialog open={!!target} onClose={() => void close()} title={open === 'new' ? 'New skill' : open?.name ?? ''} width={720} footer={mine ? <><Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" loading={busy} disabled={!doc} onClick={() => void save()}>Save skill</Button></> : <Button onClick={onClose}>Close</Button>}>
      <div className="tl-form">
        {error && <p className="tl-note is-bad" role="alert"><CircleAlert size={15} />{error}</p>}
        {!doc ? !error && <div className="tl-wait"><Spinner /></div> : mine ? <>
          <div className="tl-two"><TextField label="Name" value={doc.name} placeholder="weekly-report" onChange={e => setDoc({ ...doc, name: slug(e.target.value) })} error={tried ? badName || undefined : undefined} hint="Lowercase words with dashes" /><TextField label="When to use it" value={doc.description} placeholder="Writes the weekly report from my notes" onChange={e => setDoc({ ...doc, description: e.target.value })} error={tried ? badText || undefined : undefined} hint="The AIs read this line to decide" /></div>
          <div className="ui-field"><label>Instructions</label><div className="tl-editor"><Suspense fallback={<div className="tl-wait"><Spinner /></div>}><Editor text={doc.body} titles={() => []} label="Instructions" hint="Write the steps in plain words." onChange={body => setDoc(d => d && { ...d, body })} /></Suspense></div></div>
        </> : <><p className="tl-silent">{doc.description}</p><pre className="tl-pre">{doc.body}</pre></>}
      </div>
    </Dialog>
  )
}

/* ---------- Plugins ---------- */
function Plugins() {
  const guard = useStore(s => s.guard), project = useStore(s => s.project?.path), { list, error, load } = useList(api.pluginsList), [look, setLook] = useState<Plugin | null>(null), [busy, setBusy] = useState(false)
  const install = async () => { const path = await guard(() => pickFolder('Choose a plugin folder')); if (!path) return; setBusy(true); const p = await guard(() => api.pluginInstall(path)); setBusy(false); await load(); if (p) setLook(p) }
  const set = async (p: Plugin, on: boolean) => { if (await guard(async () => { await api.pluginSetEnabled(p.id, on)
    // The dialog just listed these skills, so turning the plugin on turns them on too. Its servers run programs, so each keeps its own switch.
    if (on) for (const s of (await api.skillsList(project)).filter(s => s.source === 'plugin' && !s.enabled && (s.id.startsWith(`plugin:${p.id}:`) || s.plugin === p.name))) await api.skillSetEnabled(s.id, true)
    return true })) { setLook(null); void load() } }
  const remove = async (p: Plugin) => { if (await confirm({ title: `Remove "${p.name}"?`, body: 'Its skills and servers stop working here. The folder you installed it from is not touched.', action: 'Remove plugin', danger: true }) && await guard(async () => { await api.pluginRemove(p.id); return true })) void load() }
  const add = <Button variant="primary" icon={<FolderPlus size={15} />} loading={busy} onClick={() => void install()}>Install from a folder</Button>
  return (
    <>
      <div className="tl-intro"><p>A plugin is a folder that bundles skills, prompts and servers. New ones stay off until you have seen what is inside.</p>{!!list?.length && add}</div>
      {!list ? <State error={error} load={load} what="Plugins" /> : !list.length ? <Empty icon={<Blocks size={22} />} title="No plugins installed" body="Choose a plugin folder on this PC. Conjunct copies it, shows you what it contains, and leaves it off until you say so." action={add} />
        : <ul className="tl-rows">{list.map(p => <li key={p.id} className="tl-row"><button type="button" className="tl-main" onClick={() => setLook(p)}><strong>{p.name}<small>{p.version}</small></strong><span>{p.description || 'No description'}</span><span className="tl-has">{contents(p)}</span></button>
          <Menu label={`${p.name} actions`} align="end" trigger={<IconButton label="More"><MoreHorizontal size={16} /></IconButton>} items={[{ label: 'See what is inside', icon: <Eye size={15} />, onSelect: () => setLook(p) }, { label: 'Show in Explorer', onSelect: () => void guard(() => api.revealPath(p.path)) }, 'sep', { label: 'Remove', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove(p) }]} />
          <Switch label={`Use ${p.name}`} checked={p.enabled} onChange={on => (on ? setLook(p) : void set(p, false))} /></li>)}</ul>}
      <PluginDialog plugin={look} project={project} onClose={() => setLook(null)} onEnable={p => void set(p, true)} />
    </>
  )
}
const contents = (p: Plugin) => [p.skills && plural(p.skills, 'skill'), p.prompts && plural(p.prompts, 'prompt'), p.mcpServers && plural(p.mcpServers, 'MCP server')].filter(Boolean).join(', ') || 'Nothing Conjunct can use'
function PluginDialog({ plugin, project, onClose, onEnable }: { plugin: Plugin | null; project?: string; onClose(): void; onEnable(p: Plugin): void }) {
  const [p, setP] = useState<Plugin | null>(plugin), [inside, setInside] = useState<{ skills: Skill[]; servers: McpServer[] } | null>(null)
  useEffect(() => {
    if (!plugin) return
    setP(plugin); setInside(null); let live = true
    const own = (x: { plugin?: string }) => !!x.plugin && (x.plugin === plugin.id || same(x.plugin, plugin.name))
    Promise.all([api.skillsList(project).catch(() => []), api.mcpList().catch(() => [])]).then(([s, m]) => { if (live) setInside({ skills: s.filter(own), servers: m.filter(own) }) })
    return () => { live = false }
  }, [plugin, project])
  const part = (n: number, one: string, rows: ReactNode[]) => !!n && <div className="tl-inside"><h3>{plural(n, one)}</h3>{rows.length ? <ul>{rows}</ul> : <p className="tl-silent">Names are listed once it is turned on.</p>}</div>
  return (
    <Dialog open={!!plugin} onClose={onClose} title={p?.name ?? ''} width={520} footer={p?.enabled ? <Button onClick={onClose}>Close</Button> : <><Button variant="ghost" onClick={onClose}>Keep it off</Button><Button variant="primary" onClick={() => p && onEnable(p)}>Turn on</Button></>}>
      {p && <div className="tl-form">
        <p className="tl-silent">{p.description || 'This plugin has no description.'} Version {p.version || 'not stated'}.</p>
        {p.mcpServers > 0 && <p className="tl-note is-warn"><ShieldAlert size={15} />{p.mcpServers === 1 ? 'Its server stays' : 'Its servers stay'} off until you turn {p.mcpServers === 1 ? 'it' : 'each one'} on under MCP servers. A server can run a program on this PC, so check where the plugin came from first.</p>}
        {!inside ? <div className="tl-wait"><Spinner /></div> : <>
          {part(p.skills, 'skill', inside.skills.map(s => <li key={s.id}><strong>{s.name}</strong><span>{s.description}</span></li>))}
          {part(p.mcpServers, 'MCP server', inside.servers.map(s => <li key={s.id}><strong>{s.name}</strong><code>{where(s)}</code></li>))}
          {p.prompts > 0 && <div className="tl-inside"><h3>{plural(p.prompts, 'prompt')}</h3></div>}
          {!p.skills && !p.mcpServers && !p.prompts && <p className="tl-silent">No skills, prompts or servers were found inside, so turning it on changes nothing.</p>}
        </>}
      </div>}
    </Dialog>
  )
}

/* ---------- MCP servers ---------- */
const where = (s: McpServer) => (s.transport === 'stdio' ? [s.command, joinArgs(s.args)].filter(Boolean).join(' ') : s.url ?? '')
function Servers({ start }: { start?: Start }) {
  const guard = useStore(s => s.guard), { list, setList, error, load } = useList(api.mcpList), [edit, setEdit] = useState<McpServer | null>(() => (start === 'new' ? blankServer() : null)), [paste, setPaste] = useState(start === 'paste'), [tests, setTests] = useState<Record<string, McpTest | 'busy'>>({})
  const test = async (s: McpServer) => { setTests(t => ({ ...t, [s.id]: 'busy' })); let r: McpTest; try { r = await api.mcpTest(s) } catch (e) { r = { ok: false, detail: text(e), tools: [] } } setTests(t => ({ ...t, [s.id]: r })) }
  const flip = async (s: McpServer, enabled: boolean) => { setList(l => l!.map(x => (x.id === s.id ? { ...x, enabled } : x))); if (!(await guard(() => api.mcpSave({ ...s, enabled })))) void load() }
  const remove = async (s: McpServer) => { if (await confirm({ title: `Delete "${s.name}"?`, body: 'Your AIs lose its tools. The program itself stays on this PC.', action: 'Delete server', danger: true }) && await guard(async () => { await api.mcpDelete(s.id); return true })) void load() }
  const acts = <><Button icon={<ClipboardPaste size={15} />} onClick={() => setPaste(true)}>Paste a setup</Button><Button variant="primary" icon={<Plus size={15} />} onClick={() => setEdit(blankServer())}>Add server</Button></>
  return (
    <>
      <div className="tl-intro"><p>An MCP server gives your AIs extra tools, and a server with a command runs that program on this PC, so add only ones you trust.</p>{!!list?.length && acts}</div>
      {!list ? <State error={error} load={load} what="Servers" /> : !list.length ? <Empty icon={<Plug size={22} />} title="No servers yet" body="Most guides show a block that starts with mcpServers. Copy it and paste it here, or fill in the form." action={acts} />
        : <ul className="tl-rows">{list.map(s => { const t = tests[s.id]; return <li key={s.id}><div className="tl-row"><div className="tl-main"><strong>{s.name}<small>{s.transport === 'stdio' ? 'Program' : 'Web address'}</small></strong><code title={where(s)}>{where(s)}</code>{s.source === 'plugin' && <span>From the plugin {s.plugin}</span>}</div>
          <Button size="s" loading={t === 'busy'} onClick={() => void test(s)}>Test</Button>
          {s.source === 'yours' && <Menu label={`${s.name} actions`} align="end" trigger={<IconButton label="More"><MoreHorizontal size={16} /></IconButton>} items={[{ label: 'Edit', icon: <PencilLine size={15} />, onSelect: () => setEdit(s) }, 'sep', { label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove(s) }]} />}
          <Switch label={`Use ${s.name}`} checked={s.enabled} onChange={on => void flip(s, on)} /></div>
          {t && t !== 'busy' && <TestResult t={t} onClose={() => setTests(x => { const n = { ...x }; delete n[s.id]; return n })} />}</li> })}</ul>}
      <ServerDialog server={edit} all={list ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load() }} />
      <PasteDialog open={paste} all={list ?? []} onClose={() => setPaste(false)} onDone={() => { setPaste(false); void load() }} />
    </>
  )
}
const TestResult = ({ t, onClose }: { t: McpTest; onClose?(): void }) => (
  <div className={`tl-test ${t.ok ? 'is-ok' : 'is-bad'}`} role="status"><header>{t.ok ? <CircleCheck size={15} /> : <CircleAlert size={15} />}<span className="selectable">{t.detail}{t.ok && `. ${t.tools.length ? plural(t.tools.length, 'tool') : 'No tools offered'}`}</span>{onClose && <IconButton label="Hide result" size="s" onClick={onClose}><X size={13} /></IconButton>}</header>
    {!!t.tools.length && <ul>{t.tools.map(x => <li key={x.name}><code>{x.name}</code><span>{x.description}</span></li>)}</ul>}</div>
)
type Pair = { k: string; v: string; show: boolean }
function Pairs({ label, rows, set, hint, add }: { label: string; rows: Pair[]; set(r: Pair[]): void; hint: string; add: string }) {
  const put = (i: number, p: Partial<Pair>) => set(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  return (
    <div className="ui-field"><label>{label}</label>
      {rows.map((r, i) => <div className="tl-pair" key={i}><TextField aria-label={`${label}, name ${i + 1}`} placeholder="Name" value={r.k} onChange={e => put(i, { k: e.target.value })} /><TextField aria-label={`${label}, value ${i + 1}`} placeholder="Value" type={r.show ? 'text' : 'password'} autoComplete="new-password" value={r.v} onChange={e => put(i, { v: e.target.value })} /><IconButton label={r.show ? 'Hide value' : 'Show value'} onClick={() => put(i, { show: !r.show })}>{r.show ? <EyeOff size={15} /> : <Eye size={15} />}</IconButton><IconButton label="Remove" onClick={() => set(rows.filter((_, j) => j !== i))}><X size={15} /></IconButton></div>)}
      <div className="tl-pair-foot"><Button size="s" variant="ghost" icon={<Plus size={13} />} onClick={() => set([...rows, { k: '', v: '', show: false }])}>{add}</Button><span className="ui-hint">{hint}</span></div></div>
  )
}
const pairs = (o: Record<string, string>): Pair[] => Object.entries(o).map(([k, v]) => ({ k, v, show: false })), record = (p: Pair[]) => Object.fromEntries(p.filter(x => x.k.trim()).map(x => [x.k.trim(), x.v]))
function ServerDialog({ server, all, onClose, onSaved }: { server: McpServer | null; all: McpServer[]; onClose(): void; onSaved(): void }) {
  const [s, setS] = useState<McpServer>(blankServer), [args, setArgs] = useState(''), [env, setEnv] = useState<Pair[]>([]), [head, setHead] = useState<Pair[]>([]), [tried, setTried] = useState(false), [busy, setBusy] = useState<'save' | 'test' | null>(null), [result, setResult] = useState<McpTest | null>(null), [error, setError] = useState('')
  useEffect(() => { if (server) { setS(server); setArgs(joinArgs(server.args)); setEnv(pairs(server.env)); setHead(pairs(server.headers)); setTried(false); setResult(null); setError('') } }, [server])
  const web = s.transport !== 'stdio', made: McpServer = { ...s, name: s.name.trim(), command: web ? undefined : s.command?.trim(), args: web ? [] : splitArgs(args), url: web ? s.url?.trim() : undefined, env: web ? {} : record(env), headers: web ? record(head) : {} }, bad = serverProblem(made, all), show = tried ? bad : {}
  const run = async (what: 'save' | 'test') => {
    setTried(true); const p = what === 'test' ? { command: bad.command, url: bad.url } : bad; if (Object.values(p).some(Boolean)) return
    setBusy(what); setError(''); setResult(null)
    try { if (what === 'test') setResult(await api.mcpTest(made)); else { await api.mcpSave(made); onSaved() } } catch (e) { setError(text(e)) } finally { setBusy(null) }
  }
  return (
    <Dialog open={!!server} onClose={onClose} title={s.id ? `Edit ${server?.name ?? s.name}` : 'Add MCP server'} width={560} footer={<><Button loading={busy === 'test'} disabled={!!busy} onClick={() => void run('test')}>Test</Button><span className="tl-grow" /><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy === 'save'} disabled={!!busy} onClick={() => void run('save')}>Save server</Button></>}>
      <div className="tl-form">
        <TextField label="Name" value={s.name} onChange={e => setS({ ...s, name: e.target.value })} error={show.name} placeholder="files" />
        <Segmented label="How it connects" value={web ? 'web' : 'stdio'} onChange={v => { setResult(null); setS({ ...s, transport: v === 'web' ? 'http' : 'stdio' }) }} options={[{ value: 'stdio', label: 'Program on this PC' }, { value: 'web', label: 'Web address' }]} />
        {web ? <>
          <TextField label="Address" value={s.url ?? ''} onChange={e => setS({ ...s, url: e.target.value })} error={show.url} placeholder="https://example.com/mcp" />
          <label className="tl-check"><input type="checkbox" checked={s.transport === 'sse'} onChange={e => setS({ ...s, transport: e.target.checked ? 'sse' : 'http' })} />Use the older SSE connection. Only if the guide says so.</label>
          <Pairs label="Headers" rows={head} set={setHead} add="Add header" hint="For example Authorization" />
        </> : <>
          <TextField label="Program" value={s.command ?? ''} onChange={e => setS({ ...s, command: e.target.value })} error={show.command} placeholder="npx" className="is-mono" />
          <TextField label="Arguments" value={args} onChange={e => setArgs(e.target.value)} placeholder={'-y @modelcontextprotocol/server-filesystem "C:\\My files"'} hint="Put quotes around a path that has spaces." className="is-mono" />
          <Pairs label="Environment values" rows={env} set={setEnv} add="Add value" hint="Keys and settings the program needs" />
          <p className="tl-note is-warn"><ShieldAlert size={15} />Testing or turning this on runs the program above on this PC with your permissions.</p>
        </>}
        {error && <p className="tl-note is-bad" role="alert"><CircleAlert size={15} />{error}</p>}
        {result && <TestResult t={result} />}
      </div>
    </Dialog>
  )
}
function PasteDialog({ open, all, onClose, onDone }: { open: boolean; all: McpServer[]; onClose(): void; onDone(): void }) {
  const [raw, setRaw] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => { if (open) { setRaw(''); setError('') } }, [open])
  let found: McpServer[] = [], problem = ''
  if (raw.trim()) try { found = parseMcpJson(raw) } catch (e) { problem = text(e) }
  const fresh = found.filter(s => !all.some(o => same(o.name, s.name)))
  const add = async () => { setBusy(true); setError(''); try { for (const s of fresh) await api.mcpSave(s); useStore.getState().toast(`${plural(fresh.length, 'server')} added, turned off. Test, then turn on.`, 'ok'); onDone() } catch (e) { setError(text(e)) } finally { setBusy(false) } }
  return (
    <Dialog open={open} onClose={onClose} title="Paste a setup" width={560} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!fresh.length} onClick={() => void add()}>{fresh.length ? `Add ${plural(fresh.length, 'server')}` : 'Add'}</Button></>}>
      <div className="tl-form"><TextArea label="mcpServers block" autoFocus className="is-mono" rows={9} spellCheck={false} value={raw} onChange={e => setRaw(e.target.value)} error={problem || undefined} placeholder={'{\n  "mcpServers": {\n    "files": { "command": "npx", "args": ["-y", "..."] }\n  }\n}'} />
        {!!found.length && <div className="tl-inside"><h3>Found {plural(found.length, 'server')}</h3><ul>{found.map(s => <li key={s.name}><strong>{s.name}{!fresh.includes(s) && <small>You already have one with this name, so it is skipped</small>}</strong><code>{where(s)}</code>{!!(Object.keys(s.env).length + Object.keys(s.headers).length) && <span>With {[...Object.keys(s.env), ...Object.keys(s.headers)].join(', ')}</span>}</li>)}</ul></div>}
        {error && <p className="tl-note is-bad" role="alert"><CircleAlert size={15} />{error}</p>}<p className="tl-silent">They are added turned off. Nothing runs until you test one or turn it on.</p></div>
    </Dialog>
  )
}
