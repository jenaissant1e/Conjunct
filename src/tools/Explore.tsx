import { useEffect, useState } from 'react'
import { ArrowRight, Blocks, BookOpen, BookText, Check, Clock, FolderOpen, Globe, KeyRound, LibraryBig, MoreHorizontal, Plug, Plus, Trash2 } from 'lucide-react'
import { openLink } from '../chat/local'
import { api } from '../lib/api'
import { useStore, type View } from '../lib/store'
import type { McpServer, Plugin, Skill } from '../lib/types'
import { closeSettings } from '../shell/state'
import { Button, confirm, Dialog, IconButton, Menu, Switch, TextField } from '../ui'
import { added, CATALOG, matches, type Offer, serverOf } from './catalog'
import { MARKS } from './marks'

const go = (v: View) => { closeSettings(); useStore.getState().setView(v) }
const FEATURES: [string, string, typeof Clock, View][] = [['Scheduled', 'Run it at a set time', Clock, 'automations'], ['Eye', 'Browser beside your chat', Globe, 'browser'], ['Vault', 'Notes every AI can read', BookOpen, 'vault'], ['Prompt library', 'Ready-made instructions', LibraryBig, 'presets']]
const Mark = ({ o, size = 34 }: { o: Pick<Offer, 'name' | 'color' | 'mark'>; size?: number }) => <span className="ex-mark" style={{ width: size, height: size, '--c': o.color } as React.CSSProperties} aria-hidden>{o.mark && MARKS[o.mark] ? <svg viewBox="0 0 24 24" fill="currentColor"><path d={MARKS[o.mark]} /></svg> : <b>{o.name[0]}</b>}</span>

/** Everything in one place: what is on, what this project brings, and connectors to add. */
export function Explore({ q, only, onTab }: { q: string; only: 'all' | 'connectors'; onTab: (t: 'skills' | 'folders' | 'servers') => void }) {
  const project = useStore(s => s.project), guard = useStore(s => s.guard)
  const [servers, setServers] = useState<McpServer[]>([]), [plugins, setPlugins] = useState<Plugin[]>([]), [skills, setSkills] = useState<Skill[]>([]), [add, setAdd] = useState<Offer | null>(null), [all, setAll] = useState(false)
  const load = async () => { const [m, p, s] = await Promise.all([api.mcpList().catch(() => []), api.pluginsList().catch(() => []), api.skillsList(project?.path).catch(() => [])]); setServers(m); setPlugins(p); setSkills(s) }
  useEffect(() => { void load() }, [project?.path])
  const flip = async (s: McpServer, enabled: boolean) => { setServers(l => l.map(x => (x.id === s.id ? { ...x, enabled } : x))); if (!(await guard(() => api.mcpSave({ ...s, enabled })))) void load() }
  const remove = async (s: McpServer, name: string) => { if (await confirm({ title: `Remove ${name}?`, body: 'Your AIs lose its tools, and its key is deleted from this app.', action: 'Remove', danger: true }) && await guard(async () => { await api.mcpDelete(s.id); return true })) void load() }
  const offerOf = (s: McpServer) => CATALOG.find(o => added(o, [s])), here = skills.filter(s => s.source === 'project')
  const mine = servers.map(s => ({ s, o: offerOf(s) })).filter(({ s, o }) => matches(q, s.name, o?.name, o?.by, o?.text)), folders = only === 'all' ? plugins.filter(p => matches(q, p.name, p.description)) : [], offers = CATALOG.filter(o => !added(o, servers) && matches(q, o.name, o.by, o.text))
  const some = all || q ? mine : mine.slice(0, 5)
  return <>
    {only === 'all' && !q && <div className="ex-cards">{FEATURES.map(([name, text, Icon, view]) => <button key={name} type="button" onClick={() => go(view)}><Icon size={18} /><b>{name}</b><small>{text}</small></button>)}</div>}
    {only === 'all' && project && here.length > 0 && !q && <section className="ex-sec"><header><h2>In this project</h2><span className="ex-chip"><FolderOpen size={13} />{project.name}</span></header>
      <ul className="ex-list">{here.map(s => <li key={s.id}><span className="ex-mark" style={{ width: 34, height: 34, '--c': 'var(--text-3)' } as React.CSSProperties} aria-hidden><BookText /></span><button type="button" className="ex-name" onClick={() => onTab('skills')}><b>{s.name}</b><small>Skill · {s.description}</small></button>{s.enabled ? <em>On</em> : <em>Off</em>}</li>)}</ul></section>}
    <section className="ex-sec"><header><h2>Your plugins</h2>{mine.length > 5 && !q && <button type="button" className="ex-more" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${mine.length}`}<ArrowRight size={14} /></button>}</header>
      {!mine.length && !folders.length ? <p className="ex-none">{q ? 'None of your plugins match.' : 'Nothing added yet. Pick one below, it takes one click.'}</p> : <ul className="ex-list">
        {some.map(({ s, o }) => <li key={s.id}>{o ? <Mark o={o} /> : <span className="ex-mark" style={{ width: 34, height: 34, '--c': 'var(--text-3)' } as React.CSSProperties} aria-hidden><Plug /></span>}<button type="button" className="ex-name" onClick={() => onTab('servers')}><b>{o?.name ?? s.name}</b><small>{o ? `Connector · By ${o.by}` : s.transport === 'stdio' ? 'Program on this PC' : 'Web address'}</small></button>
          {s.source === 'yours' && <Menu label={`${o?.name ?? s.name} actions`} align="end" trigger={<IconButton label="More"><MoreHorizontal size={16} /></IconButton>} items={[{ label: 'Details and test', onSelect: () => onTab('servers') }, { label: 'Remove', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove(s, o?.name ?? s.name) }]} />}<Switch label={`Use ${o?.name ?? s.name}`} checked={s.enabled} onChange={on => void flip(s, on)} /></li>)}
        {folders.map(p => <li key={p.id}><span className="ex-mark" style={{ width: 34, height: 34, '--c': 'var(--accent)' } as React.CSSProperties} aria-hidden><Blocks /></span><button type="button" className="ex-name" onClick={() => onTab('folders')}><b>{p.name}</b><small>Plugin · {p.description || 'From a folder'}</small></button><em>{p.enabled ? 'On' : 'Off'}</em></li>)}
      </ul>}</section>
    {(offers.length > 0 || q) && <section className="ex-sec"><header><h2>Popular plugins</h2></header>{offers.length ? <ul className="ex-grid">{offers.map(o => <li key={o.id}><button type="button" onClick={() => setAdd(o)}><Mark o={o} /><span><b>{o.name}</b><small>{o.text}</small><em>Connector · By {o.by}{o.key ? ' · Needs a key' : o.node ? ' · Needs Node.js' : ''}</em></span><Plus size={16} aria-hidden /></button></li>)}</ul> : <p className="ex-none">Nothing popular matches. You can add any MCP server with Add.</p>}</section>}
    <AddDialog offer={add} taken={servers.map(s => s.name)} onClose={() => setAdd(null)} onDone={() => { setAdd(null); void load() }} />
  </>
}

function AddDialog({ offer, taken, onClose, onDone }: { offer: Offer | null; taken: string[]; onClose: () => void; onDone: () => void }) {
  const [o, setO] = useState(offer), [key, setKey] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('')
  useEffect(() => { if (offer) { setO(offer); setKey(''); setErr(''); setBusy(false) } }, [offer])
  const save = async () => {
    setBusy(true); setErr('')
    try { const s = serverOf(o!, key, taken), t = await api.mcpTest(s); if (!t.ok) setErr(t.detail); else { await api.mcpSave(s); useStore.getState().toast(`${o!.name} is on. Your AIs can use it in the next message.`, 'ok'); onDone() } } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  return <Dialog open={!!offer} onClose={onClose} title={`Add ${o?.name ?? ''}`} width={440} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!!o?.key && !key.trim()} icon={<Check size={15} />} onClick={() => void save()}>Add</Button></>}>
    {o && <form className="ex-add" onSubmit={e => { e.preventDefault(); if (!busy && (!o.key || key.trim())) void save() }}>
      <div className="ex-who"><Mark o={o} size={46} /><span><b>{o.name}</b><small>By {o.by}</small></span></div><p>{o.text}.</p>
      {o.key && <><TextField label={o.key.label} type="password" autoComplete="off" spellCheck={false} value={key} onChange={e => setKey(e.target.value)} hint="Give it only the rights you need. It is saved with your plugins on this PC and sent only to this service." /><button type="button" className="sh-link ex-get" onClick={() => openLink(o.key!.get, true)}><KeyRound size={13} />Get one from {o.by}</button></>}
      <p className="ex-fine">{o.url ? <>Your AIs send their questions to <code>{new URL(o.url).host}</code> when they use it.</> : <>It runs <code>{o.run!.join(' ')}</code> on this PC and needs Node.js.</>}</p>
      {err && <p className="pf-err" role="alert">{err}</p>}
    </form>}
  </Dialog>
}
