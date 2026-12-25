import './tools.css'
import { ArrowDownToLine, ArrowUpFromLine, Check, CircleAlert, FileInput, Inbox, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { ExternalSession, SessionMeta, TransferApp, TransferResult, TransferTarget } from '../lib/types'
import { Button, Empty, IconButton, Logo, Segmented, Spinner, TextField } from '../ui'
import { projectName, when } from './ext'
import { pickFile, pickSave } from './pick'
import { plural } from './usage'

const APPS: { value: TransferApp; label: string }[] = [{ value: 'opencode', label: 'OpenCode' }, { value: 'antigravity', label: 'Antigravity' }, { value: 'claude', label: 'Claude' }]
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))
const reload = async () => { const l = await api.sessionsList().catch(() => null); if (l) useStore.setState({ sessions: l }) }
const BATCH = 5

export default function TransferView() {
  const [tab, setTab] = useState<'in' | 'out'>('in')
  return (
    <div className="tl"><div className="tl-page">
      <header className="tl-head"><div><h1>Move conversations</h1><p>Bring them in from your other AI apps, or take one out.</p></div><Segmented label="Direction" value={tab} onChange={setTab} options={[{ value: 'in', label: 'Import', icon: <ArrowDownToLine size={13} /> }, { value: 'out', label: 'Export', icon: <ArrowUpFromLine size={13} /> }]} /></header>
      <p className="tl-safe"><ShieldCheck size={16} aria-hidden />{tab === 'in' ? 'Importing makes copies. Nothing in OpenCode, Antigravity or Claude is changed or removed.' : 'Exporting makes a copy. The conversation stays here, and nothing the other app already has is changed.'}</p>
      {tab === 'in' ? <Import /> : <Export />}
    </div></div>
  )
}

function Import() {
  const [app, setApp] = useState<TransferApp>('opencode'), [lists, setLists] = useState<Partial<Record<TransferApp, ExternalSession[]>>>({}), [errors, setErrors] = useState<Partial<Record<TransferApp, string>>>({}), [scanning, setScanning] = useState<Partial<Record<TransferApp, boolean>>>({})
  const [picked, setPicked] = useState<Set<string>>(new Set()), [q, setQ] = useState(''), [run, setRun] = useState<{ done: number; all: number } | null>(null), [result, setResult] = useState<TransferResult | null>(null), stop = useRef(false), guard = useStore(s => s.guard)
  const scan = useCallback(async (a: TransferApp) => {
    setScanning(s => ({ ...s, [a]: true })); setErrors(e => ({ ...e, [a]: undefined }))
    try { const l = await api.transferScan(a); setLists(x => ({ ...x, [a]: [...l].sort((p, r) => r.updatedAt - p.updatedAt) })) } catch (e) { setErrors(x => ({ ...x, [a]: text(e) })) } finally { setScanning(s => ({ ...s, [a]: false })) }
  }, [])
  useEffect(() => { setPicked(new Set()); setQ(''); if (!lists[app] && !scanning[app]) void scan(app) }, [app])
  const all = lists[app], name = APPS.find(a => a.value === app)!.label, shown = useMemo(() => { const w = q.toLowerCase().split(/\s+/).filter(Boolean); return (all ?? []).filter(s => { const t = `${s.title} ${s.project ?? ''}`.toLowerCase(); return w.every(x => t.includes(x)) }) }, [all, q])
  const open = shown.filter(s => !s.imported), every = open.length > 0 && open.every(s => picked.has(s.id))
  const flip = (id: string) => setPicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  const go = async () => {
    const ids = (all ?? []).filter(s => picked.has(s.id) && !s.imported).map(s => s.id), out: TransferResult = { imported: [], skipped: [] }
    stop.current = false; setResult(null); setRun({ done: 0, all: ids.length })
    for (let i = 0; i < ids.length && !stop.current; i += BATCH) {
      const part = ids.slice(i, i + BATCH)
      try { const r = await api.transferImport(app, part); out.imported.push(...r.imported); out.skipped.push(...r.skipped.map(x => ({ ...x, title: x.title || all?.find(s => s.id === x.id)?.title || x.id }))) }
      catch (e) { out.skipped.push(...part.map(id => ({ id, title: all?.find(s => s.id === id)?.title ?? id, reason: text(e) }))) }
      setRun({ done: Math.min(ids.length, i + BATCH), all: ids.length })
    }
    setRun(null); setPicked(new Set()); setResult(out); await Promise.all([reload(), scan(app)])
  }
  const file = async () => {
    const path = await guard(() => pickFile('Choose a conversation file', [{ name: 'Conversations', extensions: ['json', 'jsonl', 'md', 'markdown'] }])); if (!path) return
    setResult(null); setRun({ done: 0, all: 1 })
    const r = await guard(() => api.transferImportFile(path)); setRun(null)
    if (r) { setResult(r); await reload() }
  }
  return (
    <>
      <div className="tl-filter"><Segmented label="Import from" value={app} onChange={v => { if (!run) { setApp(v); setResult(null) } }} options={APPS.map(a => ({ ...a, icon: <Logo brand={a.value} size={14} /> }))} /><IconButton label={`Look again in ${name}`} disabled={!!scanning[app] || !!run} onClick={() => void scan(app)}><RefreshCw size={15} /></IconButton><span className="tl-grow" /><Button variant="ghost" icon={<FileInput size={15} />} disabled={!!run} onClick={() => void file()}>Import from a file</Button></div>
      {result && <Result r={result} onClose={() => setResult(null)} />}
      {errors[app] ? <Empty icon={<CircleAlert size={22} />} title={`Couldn't read ${name}'s conversations`} body={errors[app]} action={<Button onClick={() => void scan(app)}>Try again</Button>} />
        : !all ? <div className="tl-wait"><Spinner size={18} label={`Looking in ${name}`} /></div>
          : !all.length ? <Empty icon={<Inbox size={22} />} title={`No ${name} conversations found`} body={`Nothing is stored on this PC for ${name}. If you exported one elsewhere, import the file instead.`} action={<Button onClick={() => void file()}>Import from a file</Button>} />
            : <>
              <div className="tl-listhead"><label className="tl-tick"><input type="checkbox" checked={every} ref={el => { if (el) el.indeterminate = !every && open.some(s => picked.has(s.id)) }} disabled={!open.length || !!run} onChange={() => setPicked(p => { const n = new Set(p); open.forEach(s => (every ? n.delete(s.id) : n.add(s.id))); return n })} aria-label="Select all shown" /></label><TextField aria-label="Search conversations" placeholder="Search by title or project" icon={<Search size={14} />} value={q} onChange={e => setQ(e.target.value)} /><span className="tl-num">{q ? `${shown.length} of ${all.length}` : plural(all.length, 'conversation')}</span></div>
              <ul className="tl-rows is-tall">
                {shown.map(s => <li key={s.id}><label className={`tl-pickrow${s.imported ? ' is-done' : ''}`}><span className="tl-tick"><input type="checkbox" checked={s.imported || picked.has(s.id)} disabled={s.imported || !!run} onChange={() => flip(s.id)} /></span><span className="tl-main"><strong>{s.title || 'Untitled'}</strong><span title={s.project}>{projectName(s.project) ?? 'No project'}{s.messageCount !== undefined && `, ${plural(s.messageCount, 'message')}`}</span></span>{s.imported && <em className="tl-in"><Check size={13} aria-hidden />Already here</em>}<time>{when(s.updatedAt)}</time></label></li>)}
                {!shown.length && <p className="tl-silent">No conversation matches "{q}".</p>}
              </ul>
              <div className="tl-act">{run ? <><div className="tl-meter is-run" role="progressbar" aria-valuemin={0} aria-valuemax={run.all} aria-valuenow={run.done} aria-label="Importing"><i style={{ transform: `scaleX(${run.done / run.all})` }} /></div><span className="tl-num" role="status">{run.done} of {run.all}</span><Button onClick={() => { stop.current = true }}>Stop</Button></> : <><span className="tl-num">{picked.size ? `${picked.size} selected` : 'Select what to bring in'}</span><span className="tl-grow" /><Button variant="primary" icon={<ArrowDownToLine size={15} />} disabled={!picked.size} onClick={() => void go()}>{picked.size ? `Import ${plural(picked.size, 'conversation')}` : 'Import'}</Button></>}</div>
            </>}
    </>
  )
}
function Result({ r, onClose }: { r: TransferResult; onClose(): void }) {
  return (
    <div className="tl-result" role="status">
      <header>{r.imported.length ? <Check size={16} className="is-ok" /> : <CircleAlert size={16} className="is-warn" />}<strong>{r.imported.length ? `${plural(r.imported.length, 'conversation')} imported` : 'Nothing was imported'}{r.skipped.length ? `, ${r.skipped.length} skipped` : ''}</strong><span className="tl-grow" /><Button size="s" variant="ghost" onClick={onClose}>Dismiss</Button></header>
      {!!r.imported.length && <div className="tl-links">{r.imported.slice(0, 6).map(s => <button type="button" key={s.id} onClick={() => void useStore.getState().openSession(s.id)}>{s.title || 'Untitled'}</button>)}{r.imported.length > 6 && <span>and {r.imported.length - 6} more in the sidebar</span>}</div>}
      {!!r.skipped.length && <ul>{r.skipped.map((s, i) => <li key={s.id + i}><strong>{s.title || 'Untitled'}</strong><span>{s.reason}</span></li>)}</ul>}
    </div>
  )
}

const TARGETS: { value: TransferTarget; name: string; hint: string }[] = [
  { value: 'opencode', name: 'OpenCode', hint: 'Continue it in the OpenCode app' }, { value: 'claude', name: 'Claude', hint: 'Continue it in Claude Code' }, { value: 'markdown', name: 'Markdown', hint: 'A readable text file' }, { value: 'json', name: 'JSON', hint: 'A full copy you can import again' },
]
function Export() {
  const sessions = useStore(s => s.sessions), current = useStore(s => s.session?.id), [id, setId] = useState<string | null>(current ?? null), [target, setTarget] = useState<TransferTarget>('markdown'), [q, setQ] = useState(''), [busy, setBusy] = useState(false), [done, setDone] = useState<{ ok: boolean; text: string } | null>(null)
  const shown = useMemo(() => { const w = q.toLowerCase().split(/\s+/).filter(Boolean); return sessions.filter(s => { const t = `${s.title} ${s.project ?? ''}`.toLowerCase(); return w.every(x => t.includes(x)) }) }, [sessions, q]), chosen = sessions.find(s => s.id === id)
  const go = async (s: SessionMeta) => {
    setDone(null)
    try {
      let path: string | undefined
      if (target === 'markdown' || target === 'json') { const ext = target === 'json' ? 'json' : 'md', p = await pickSave('Save conversation', `${(s.title || 'Conversation').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80)}.${ext}`, [{ name: target === 'json' ? 'JSON' : 'Markdown', extensions: [ext] }]); if (!p) return; path = p }
      setBusy(true); setDone({ ok: true, text: (await api.transferExport(s.id, target, path)).detail })
    } catch (e) { setDone({ ok: false, text: text(e) }) } finally { setBusy(false) }
  }
  if (!sessions.length) return <Empty icon={<Inbox size={22} />} title="No conversations to export" body="Start one in Chat or Code, or import some first." />
  return (
    <>
      <div className="tl-listhead"><TextField aria-label="Search your conversations" placeholder="Search your conversations" icon={<Search size={14} />} value={q} onChange={e => setQ(e.target.value)} /><span className="tl-num">{plural(shown.length, 'conversation')}</span></div>
      <ul className="tl-rows" role="radiogroup" aria-label="Conversation to export">
        {shown.map(s => <li key={s.id}><label className="tl-pickrow"><span className="tl-tick"><input type="radio" name="tl-export" checked={id === s.id} onChange={() => { setId(s.id); setDone(null) }} /></span>{s.brand && <Logo brand={s.brand} size={15} />}<span className="tl-main"><strong>{s.title || 'Untitled'}</strong><span>{s.space === 'code' ? projectName(s.project) ?? 'Code' : 'Chat'}, {plural(s.messageCount, 'message')}</span></span><time>{when(s.updatedAt)}</time></label></li>)}
        {!shown.length && <p className="tl-silent">No conversation matches "{q}".</p>}
      </ul>
      <div className="tl-targets" role="radiogroup" aria-label="Export to">{TARGETS.map(t => <button type="button" role="radio" aria-checked={target === t.value} key={t.value} onClick={() => { setTarget(t.value); setDone(null) }}><strong>{(t.value === 'opencode' || t.value === 'claude') && <Logo brand={t.value} size={14} />}{t.name}</strong><span>{t.hint}</span></button>)}</div>
      <div className="tl-act">{done ? <span className={`tl-done ${done.ok ? 'is-ok' : 'is-bad'}`} role="status">{done.ok ? <Check size={15} /> : <CircleAlert size={15} />}{done.text}</span> : <span className="tl-num">{chosen ? chosen.title || 'Untitled' : 'Choose a conversation'}</span>}<span className="tl-grow" /><Button variant="primary" icon={<ArrowUpFromLine size={15} />} loading={busy} disabled={!chosen} onClick={() => chosen && void go(chosen)}>Export to {TARGETS.find(t => t.value === target)!.name}</Button></div>
    </>
  )
}
