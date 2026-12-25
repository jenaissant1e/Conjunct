import './tools.css'
import { ChartNoAxesColumn, CircleAlert, RefreshCw, Table2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Brand, Quota, UsageRow, UsageStats } from '../lib/types'
import { Button, Empty, IconButton, Logo, Segmented, Spinner } from '../ui'
import { Activity, Bars } from './charts'
import { buckets, countdown, full, isoDay, KINDS, parseDay, plans, plural, secs, short } from './usage'

const ALL = 3650
const RANGES = [{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '365', label: 'Year' }, { value: String(ALL), label: 'All time' }]
const NAME: Record<Quota['provider'], string> = { opencode: 'OpenCode', antigravity: 'Antigravity', claude: 'Claude Code', codex: 'Codex' }
type By = 'all' | 'ai' | 'model' | 'space'
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))

export default function UsageView() {
  const providers = useStore(s => s.providers), models = useStore(s => s.models)
  const [ever, setEver] = useState<UsageStats | null>(null), [part, setPart] = useState<{ days: string; stats: UsageStats } | null>(null), [range, setRange] = useState('30'), [error, setError] = useState(''), [quota, setQuota] = useState<Quota[] | null>(null), [quotaError, setQuotaError] = useState(''), [asking, setAsking] = useState(false), [by, setBy] = useState<By>('model'), [table, setTable] = useState(false), [now, setNow] = useState(Date.now)
  const want = useRef(range), asked = useRef(0); want.current = range
  const load = useCallback(async () => {
    const r = want.current
    try {
      const [a, b] = await Promise.all([api.usageStats(ALL), r === String(ALL) ? null : api.usageStats(Number(r))])
      setEver(a); if (want.current === r) setPart({ days: r, stats: b ?? a }); setError('')
    } catch (e) { setError(text(e)) }
  }, [])
  const limits = useCallback(async (force = false) => {
    if (!force && Date.now() - asked.current < 45_000) return
    asked.current = Date.now(); setAsking(true)
    try { setQuota(await api.quotaGet()); setQuotaError('') } catch (e) { setQuotaError(text(e)) } finally { setAsking(false); setNow(Date.now()) }
  }, [])
  useEffect(() => { void load() }, [range, load])
  useEffect(() => {
    void limits(true)
    let t = 0
    const soon = () => { clearTimeout(t); t = window.setTimeout(() => { void load(); void limits() }, 400) }
    const off = events.usage(soon), tick = setInterval(() => setNow(Date.now()), 20_000)
    addEventListener('focus', soon)
    return () => { clearTimeout(t); clearInterval(tick); removeEventListener('focus', soon); void off.then(f => f()) }
  }, [load, limits])
  // A limit that just reset is worth asking about again.
  useEffect(() => { if (quota?.some(q => q.resetsAt && q.resetsAt < now && q.resetsAt > asked.current)) void limits() }, [now, quota, limits])

  const today = isoDay(new Date(now)), list = useMemo(() => plans(quota ?? []), [quota]), silent = providers.filter(p => p.enabled && p.state === 'connected' && !list.some(l => l.provider === p.id))
  const nameOf = (m?: string) => (m ? models.find(x => x.key === m)?.name ?? m.replace(/^\w+:/, '') : undefined)
  const chart = useMemo(() => (part ? buckets(part.stats.days) : null), [part]), st = part?.stats
  return (
    <div className="tl"><div className="tl-page">
      <header className="tl-head"><div><h1>Usage</h1><p>Real counts reported by your AIs. Updates after every reply.</p></div></header>

      <section aria-labelledby="tl-limits">
        <div className="tl-sec"><h2 id="tl-limits">Plan limits</h2>{asking && quota ? <Spinner size={14} label="Checking limits" /> : <IconButton label="Check limits again" size="s" onClick={() => void limits(true)}><RefreshCw size={14} /></IconButton>}</div>
        {!quota && !quotaError ? <div className="tl-asking"><Spinner size={14} />Asking your AIs. This can take a few seconds.</div> : (
          <div className="tl-plans">
            {quotaError && <p className="tl-note is-bad"><CircleAlert size={15} />{quotaError}</p>}
            {list.flatMap(p => p.groups.map(g => (
              <div className="tl-plan" key={p.provider + g.name}>
                <div className="tl-plan-name"><Logo brand={p.provider} size={18} /><div><strong>{NAME[p.provider]}</strong>{g.name !== NAME[p.provider] && <span>{g.name}</span>}</div></div>
                <div className="tl-limits">{g.limits.map(l => <Limit key={l.window + l.label} q={l} now={now} />)}</div>
              </div>
            )))}
            {silent.map(p => <div className="tl-plan" key={p.id}><div className="tl-plan-name"><Logo brand={p.id} size={18} /><div><strong>{p.name}</strong><span>{p.detail}</span></div></div><p className="tl-silent">{p.name} doesn't report its plan limits, so there is nothing to show. The tokens you spend with it are counted below.</p></div>)}
            {!list.length && !silent.length && !quotaError && <p className="tl-silent">No AI is connected yet. Open Connections to sign in.</p>}
          </div>
        )}
      </section>

      {error && !ever ? <Empty icon={<CircleAlert size={22} />} title="Usage couldn't be read" body={error} action={<Button onClick={() => void load()}>Try again</Button>} />
        : !ever || !st || !chart ? <div className="tl-wait"><Spinner size={18} label="Adding up usage" /></div>
          : !ever.total.turns ? <Empty icon={<ChartNoAxesColumn size={22} />} title="No tokens spent yet" body="Send a message in Chat or Code. Your first square lights up as soon as the AI answers." />
            : <>
              <section className="tl-stats" aria-label="Totals">
                <Stat label="Today" value={short(ever.today.total)} exact={ever.today.total} note={ever.today.turns ? plural(ever.today.turns, 'turn') : 'Nothing yet'} />
                <Stat label="All time" value={short(ever.total.total)} exact={ever.total.total} note={`${plural(ever.total.turns, 'turn')} in ${plural(ever.totalSessions, 'session')}`} />
                <Stat label="Streak" value={String(ever.streak)} unit={ever.streak === 1 ? 'day' : 'days'} note={ever.streak ? (ever.today.turns ? 'Active today' : 'Use an AI today to keep it') : 'Starts with your next message'} />
                <Stat label="Longest streak" value={String(ever.longestStreak)} unit={ever.longestStreak === 1 ? 'day' : 'days'} note={ever.streak > 0 && ever.streak === ever.longestStreak ? 'You are on it now' : 'In a row'} />
              </section>
              <section aria-labelledby="tl-act"><div className="tl-sec"><h2 id="tl-act">Active days</h2><span>{plural(ever.days.slice(-365).filter(d => d.turns > 0).length, 'active day')} in the last year</span></div><Activity days={ever.days} today={today} nameOf={nameOf} /></section>
              <div className="tl-filter"><Segmented label="Time range" value={range} onChange={setRange} options={RANGES} /><span>{full(st.total.total)} tokens, {plural(st.total.turns, 'turn')}</span><span className="tl-grow" /><IconButton label={table ? 'Show chart' : 'Show as a table'} active={table} onClick={() => setTable(!table)}><Table2 size={16} /></IconButton></div>
              <section aria-labelledby="tl-time" className={part.days !== range ? 'is-stale' : ''}>
                <div className="tl-sec"><h2 id="tl-time">Tokens over time</h2><span>per {chart.unit}</span></div>
                {table ? <div className="tl-tablebox"><table className="tl-table"><thead><tr><th>{chart.unit === 'day' ? 'Day' : chart.unit === 'week' ? 'Week' : 'Month'}</th>{KINDS.map(k => <th key={k.key}>{k.label}</th>)}<th>Total</th><th>Turns</th></tr></thead><tbody>{[...chart.list].reverse().map(b => <tr key={b.key}><td>{b.long}</td>{KINDS.map(k => <td key={k.key}>{full(b[k.key])}</td>)}<td>{full(b.total)}</td><td>{full(b.turns)}</td></tr>)}</tbody></table></div> : <Bars list={chart.list} />}
              </section>
              <section aria-labelledby="tl-where" className={part.days !== range ? 'is-stale' : ''}>
                <div className="tl-sec"><h2 id="tl-where">Where they went</h2><Segmented label="Break down by" value={by} onChange={setBy} options={[{ value: 'all', label: 'Overall' }, { value: 'ai', label: 'AI' }, { value: 'model', label: 'Model' }, { value: 'space', label: 'Chat and Code' }]} /></div>
                <Breakdown s={st} by={by} />
              </section>
            </>}
      {ever && <p className="tl-foot">Days follow this PC's clock. {parseDay(today).toLocaleDateString(undefined, { dateStyle: 'full' })}.</p>}
    </div></div>
  )
}

function Limit({ q, now }: { q: Quota; now: number }) {
  const used = Math.max(0, Math.min(100, q.usedPercent)), level = used >= 90 ? 'bad' : used >= 75 ? 'warn' : 'ok', left = Math.round(100 - used)
  return (
    <div className="tl-limit">
      <div><span>{q.window === '5h' ? '5-hour limit' : q.window === 'week' ? 'Weekly limit' : q.label}</span><b>{Math.round(used)}% used</b></div>
      <div className={`tl-meter is-${level}`} role="meter" aria-label={`${q.group}, ${q.label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}><i style={{ transform: `scaleX(${used / 100})` }} /></div>
      <div className="tl-reset"><span title={q.resetsAt ? new Date(q.resetsAt).toLocaleString() : undefined}>{q.resetsAt ? countdown(q.resetsAt, now) : 'Reset time not reported'}</span>{level !== 'ok' && <em className={`is-${level}`}><CircleAlert size={12} aria-hidden />{left <= 0 ? 'Used up' : `${left}% left`}</em>}</div>
    </div>
  )
}
const Stat = ({ label, value, unit, note, exact }: { label: string; value: string; unit?: string; note: string; exact?: number }) => <div title={exact !== undefined ? `${full(exact)} tokens` : undefined}><span>{label}</span><strong>{value}{unit && <small> {unit}</small>}</strong><em>{note}</em></div>

function Breakdown({ s, by }: { s: UsageStats; by: By }) {
  const rows: { key: string; name: ReactNode; sub?: string; brand?: Brand; tokens: number; r?: UsageRow }[] =
    by === 'all' ? KINDS.map(k => ({ key: k.key, name: k.label, sub: k.hint, tokens: s.total[k.key] }))
      : by === 'ai' ? s.byProvider.map(r => ({ key: r.provider, name: NAME[r.provider], brand: r.provider, tokens: r.total, r }))
        : by === 'model' ? s.byModel.map(r => ({ key: r.modelKey, name: r.name, sub: NAME[r.provider], brand: r.brand, tokens: r.total, r }))
          : s.bySpace.map(r => ({ key: r.space, name: r.space === 'chat' ? 'Chat' : 'Code', tokens: r.total, r }))
  if (by !== 'all') rows.sort((a, b) => b.tokens - a.tokens)
  const max = Math.max(1, ...rows.map(r => r.tokens)), sum = Math.max(1, rows.reduce((n, r) => n + r.tokens, 0))
  if (!s.total.turns) return <p className="tl-silent">Nothing in this range.</p>
  return (
    <table className="tl-split"><thead><tr><th>{by === 'all' ? 'Kind' : by === 'ai' ? 'AI' : by === 'model' ? 'Model' : 'Space'}</th><th aria-label="Share, drawn" /><th>Tokens</th><th>Share</th>{by !== 'all' && <><th>Turns</th><th>Usual reply</th></>}</tr></thead>
      <tbody>{rows.map(x => <tr key={x.key}><td><div className="tl-who">{x.brand && <Logo brand={x.brand} size={16} />}<span>{x.name}{x.sub && <small>{x.sub}</small>}</span></div></td><td className="tl-hbar"><i style={{ width: `${(x.tokens / max) * 100}%` }} /></td><td title={`${full(x.tokens)} tokens`}>{short(x.tokens)}</td><td>{x.tokens && x.tokens / sum < 0.005 ? '<1' : Math.round((x.tokens / sum) * 100)}%</td>{x.r && <><td>{full(x.r.turns)}</td><td>{secs(x.r.avgMs)}</td></>}</tr>)}</tbody></table>
  )
}
