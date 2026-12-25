import './rankings.css'
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Bot, Brain, CodeXml, Coins, Crown, LockOpen, RefreshCw, Search, Trophy } from 'lucide-react'
import { openLink } from '../chat/local'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Rankings, RankRow } from '../lib/types'
import { brandOf } from '../shell/apis'
import { Button, Empty, IconButton, LogoTile, Segmented, Spinner, Switch, TextField } from '../ui'
import { type Column, dollars, leaders, type Line, lines, medals, plain, size, sorted } from './logic'

const COLUMNS: [Column, string, string][] = [['overall', 'Score', 'Points from people comparing two answers without knowing who wrote them'], ['reasoning', 'Reasoning', 'The same, for hard prompts only'], ['coding', 'Coding', 'The same, for programming questions'], ['web', 'Websites', 'Points for building web pages and apps'], ['agent', 'Agents', 'How well it finishes real tasks with tools'], ['context', 'Context', 'How much text it can keep in mind, in tokens'], ['price', 'Price', 'Dollars per million tokens, reading / writing']]
const ICON: Record<string, typeof Crown> = { 'Best overall': Crown, Reasoning: Brain, Coding: CodeXml, Agents: Bot, 'Cheapest in top 20': Coins, 'Best open model': LockOpen }
const cell = (l: Line, c: Column) => (c === 'context' ? size(l.context) : c === 'price' ? (l.input === undefined ? '–' : `${dollars(l.input)} / ${dollars(l.output)}`) : l[c] === undefined ? '–' : c === 'agent' ? l[c]!.toFixed(1) : Math.round(l[c]!).toString())
const day = (d: string) => (d ? new Date(`${d}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : '')

export default function RankingsView() {
  const [r, setR] = useState<Rankings | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [tab, setTab] = useState<'text' | 'image' | 'video'>('text'), [q, setQ] = useState(''), [open, setOpen] = useState(false), [mine, setMine] = useState(false), [by, setBy] = useState<Column>('overall'), [turned, setTurned] = useState(false), [all, setAll] = useState(false)
  const models = useStore(s => s.models)
  const load = async (fresh = false) => { setBusy(true); try { setR(await api.rankingsGet(fresh)); setErr('') } catch (e) { if (r) useStore.getState().toast(String(e), 'error'); else setErr(String(e)) } finally { setBusy(false) } }
  useEffect(() => { void load(); const t = setInterval(() => void load(), 3_600_000); return () => clearInterval(t) }, [])
  const list = useMemo(() => (r ? lines(r) : []), [r]), own = useMemo(() => new Set(models.map(m => plain(m.name))), [models]), top = useMemo(() => Object.fromEntries(COLUMNS.map(([c]) => [c, medals(list, c)])) as Record<Column, Map<string, number>>, [list])
  const fits = (name: string, org: string, free: boolean) => (!open || free) && (!mine || own.has(plain(name))) && q.toLowerCase().split(/\s+/).every(w => `${name} ${org}`.toLowerCase().includes(w))
  const shown = sorted(list.filter(l => fits(l.name, l.org, l.open)), by, turned), sort = (c: Column) => { if (c === by) setTurned(!turned); else { setBy(c); setTurned(false) } }
  if (!r) return <div className="tl"><div className="tl-page">{err ? <Empty icon={<Trophy size={22} />} title="No rankings right now" body={err} action={<Button loading={busy} onClick={() => void load()}>Try again</Button>} /> : <div className="tl-wait"><Spinner size={18} label="Loading the rankings" /></div>}</div></div>
  return <div className="tl"><div className="rk">
    <header><div><h1>AI leaderboard</h1><p>Which AI is best right now, from people voting on answers without knowing who wrote them.</p></div><span className="rk-live">Published {day(r.date)}</span><IconButton label="Look for newer rankings" disabled={busy} onClick={() => void load(true)}>{busy ? <Spinner size={15} /> : <RefreshCw size={15} />}</IconButton></header>
    <div className="rk-top">{leaders(list).map(x => { const I = ICON[x.what]; return <div key={x.what}><small><I size={13} />{x.what}</small><b title={x.name}>{x.name}</b><span>{x.value}</span></div> })}</div>
    <div className="rk-bar"><Segmented label="Kind" value={tab} onChange={setTab} options={[{ value: 'text', label: 'Chat and code' }, { value: 'image', label: 'Images' }, { value: 'video', label: 'Video' }]} /><TextField aria-label="Search models" placeholder="Search" icon={<Search size={14} />} value={q} onChange={e => setQ(e.target.value)} />
      <label>Open models<Switch label="Open models only" checked={open} onChange={setOpen} /></label>{tab === 'text' && <label>Only mine<Switch label="Only AIs I have connected" checked={mine} onChange={setMine} /></label>}</div>
    {tab === 'text' ? <div className="rk-scroll"><table><thead><tr><th>#</th><th>Model</th>{COLUMNS.map(([c, name, about]) => <th key={c} aria-sort={by === c ? (turned ? 'ascending' : 'descending') : undefined}><button type="button" title={about} onClick={() => sort(c)}>{name}{by === c && (turned ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</button></th>)}</tr></thead>
      <tbody>{(all || q ? shown : shown.slice(0, 40)).map(l => <tr key={l.name}><td>{l.rank}</td><th scope="row"><span><LogoTile brand={brandOf(l.name)} size={28} /><span><b>{l.name}{l.fresh && <em>New</em>}{own.has(plain(l.name)) && <em className="is-mine">Yours</em>}</b><small>{[l.org, l.open && 'Open'].filter(Boolean).join(' · ')}</small></span></span></th>{COLUMNS.map(([c]) => <td key={c}><span className={`rk-n is-${top[c].get(l.name) ?? 0}`}>{cell(l, c)}</span></td>)}</tr>)}</tbody></table></div> : <Simple rows={r[tab].filter(x => fits(x.name, x.org, x.open))} />}
    {tab === 'text' && !shown.length && <p className="ex-none">Nothing matches.</p>}
    {tab === 'text' && !all && !q && shown.length > 40 && <Button onClick={() => setAll(true)}>Show all {shown.length}</Button>}
    <footer>Scores by <button type="button" className="sh-link" onClick={() => openLink('https://arena.ai/leaderboard')}>Arena</button>, used under <button type="button" className="sh-link" onClick={() => openLink('https://creativecommons.org/licenses/by/4.0/')}>CC BY 4.0</button>. Context and prices by <button type="button" className="sh-link" onClick={() => openLink('https://openrouter.ai/models')}>OpenRouter</button>. Checked again every six hours. A dash means nobody has published it.</footer>
  </div></div>
}
function Simple({ rows }: { rows: RankRow[] }) {
  const most = rows[0]?.score ?? 1, least = rows[rows.length - 1]?.score ?? 0
  return rows.length ? <ol className="rk-simple">{rows.map((x, i) => <li key={x.name}><i>{i + 1}</i><LogoTile brand={brandOf(x.name)} size={28} /><span><b>{x.name}</b><small>{[x.org, x.open && 'Open'].filter(Boolean).join(' · ')}</small></span><u aria-hidden><s style={{ width: `${12 + 88 * ((x.score - least) / (most - least || 1))}%` }} /></u><strong>{Math.round(x.score)}</strong></li>)}</ol> : <p className="ex-none">Nothing matches.</p>
}
