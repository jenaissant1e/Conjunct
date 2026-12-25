import '../chat/chat.css'
import './automations.css'
import { useState } from 'react'
import { Ban, CalendarClock, ChevronRight, CircleAlert, CircleCheck, CirclePause, CopyPlus, Hand, Lightbulb, MoreHorizontal, Pause, PencilLine, Play, Plus, SkipForward, Square, Trash2 } from 'lucide-react'
import { modeOf } from '../chat/logic/access'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Automation, AutomationRun } from '../lib/types'
import { Button, confirm, cx, Empty, IconButton, Logo, Menu, Spinner, Switch } from '../ui'
import { AutomationForm } from './AutomationForm'
import { forgetPaused, openRun, pauseAll, pausedIn, resumeAll, useAutomations, useNow } from './data'
import { blank, copyOf, describe, example, EXAMPLES, isActive, plural, STATUS, took, when } from './logic'

const guard = <R,>(f: () => Promise<R>) => useStore.getState().guard(f)
const ICON = { done: CircleCheck, error: CircleAlert, cancelled: Ban, skipped: SkipForward, waiting: Hand }
const Mark = ({ status }: { status: AutomationRun['status'] }) => { if (status === 'running') return <Spinner size={14} />; const I = ICON[status]; return <I size={14} className={`au-${status}`} aria-hidden /> }
/** The last part of a folder path. */
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

function RunRow({ run, now }: { run: AutomationRun; now: number }) {
  const body = <><Mark status={run.status} /><span className="au-run-main"><span><b>{STATUS[run.status]}</b> {run.reason}</span>{run.detail && <small>{run.detail}</small>}</span><span className="au-run-time">{when(run.startedAt, now)}{run.status !== 'skipped' && <small>{took(run, now)}</small>}</span></>
  return <li>{run.sessionId ? <button type="button" className="au-run" onClick={() => void openRun(run)} title="Open its session">{body}<ChevronRight size={14} aria-hidden /></button> : <div className="au-run">{body}<i /></div>}</li>
}

function Item({ a, runs, now, open, onOpen, onEdit, onCopy }: { a: Automation; runs: AutomationRun[]; now: number; open: boolean; onOpen: () => void; onEdit: () => void; onCopy: () => void }) {
  const model = useStore(s => s.models.find(m => m.key === a.modelKey)), [busy, setBusy] = useState(false), [all, setAll] = useState(false), [stopping, setStopping] = useState('')
  const last = a.lastRun, active = runs.find(isActive) ?? (isActive(last) ? last : undefined), shown = all ? runs : runs.slice(0, 8)
  const toggle = async (enabled: boolean) => { setBusy(true); if (await guard(() => api.automationSave({ ...a, enabled }))) forgetPaused(a.id); setBusy(false) }
  const start = async () => { setBusy(true); const r = await guard(() => api.automationRun(a.id)); if (r?.status === 'skipped') useStore.getState().toast(r.detail ?? 'It could not start now.'); setBusy(false) }
  const stop = async () => { if (!active) return; setStopping(active.id); if (await guard(async () => { await api.automationStop(active.id); return true }) === undefined) setStopping('') }
  const remove = async () => {
    if (!await confirm({ title: `Delete ${a.name}?`, body: `Its history goes too${active ? ', and the run that is going is stopped' : ''}. The sessions it made stay in the sidebar.`, action: 'Delete', danger: true })) return
    if (await guard(async () => { await api.automationDelete(a.id); return true })) forgetPaused(a.id)
  }
  const next = active ? STATUS[active.status] : !a.enabled ? 'Off' : a.nextRunAt ? (a.nextRunAt <= now ? 'Starting' : `Next: ${when(a.nextRunAt, now)}`) : a.trigger.type === 'files' ? 'Watching files' : a.trigger.type === 'startup' ? 'Next time you open the app' : 'Ready'
  return (
    <li className={cx('au-item', open && 'au-open', !a.enabled && !active && 'au-off')}>
      <div className="au-row">
        <button type="button" className="au-main" aria-expanded={open} onClick={onOpen}>
          <ChevronRight size={15} className="au-chev" aria-hidden />
          <span className="au-what"><strong>{a.name}</strong><span>{describe(a.trigger, now)}{a.project ? ` · ${base(a.project)}` : ' · Chat'}</span></span>
          <span className="au-state"><span className={cx(active?.status === 'waiting' && 'au-needs')}>{next}</span>{last && !active && <span className="au-last"><Mark status={last.status} />{STATUS[last.status]}, {when(last.endedAt ?? last.startedAt, now)}</span>}{active && <span className="au-last"><Mark status={active.status} />{took(active, now)}</span>}</span>
        </button>
        {active ? <IconButton label={`Stop ${a.name}`} disabled={stopping === active.id} onClick={() => void stop()}><Square size={14} fill="currentColor" /></IconButton> : <IconButton label={`Run ${a.name} now`} disabled={busy} onClick={() => void start()}><Play size={15} /></IconButton>}
        <Menu align="end" label={a.name} trigger={<IconButton label={`More for ${a.name}`}><MoreHorizontal size={16} /></IconButton>} items={[
          { label: 'Edit', icon: <PencilLine size={14} />, onSelect: onEdit }, { label: 'Duplicate', icon: <CopyPlus size={14} />, onSelect: onCopy }, 'sep', { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove() }]} />
        <Switch label={`${a.name} is on`} checked={a.enabled} disabled={busy} onChange={b => void toggle(b)} />
      </div>
      {!open && last?.status === 'error' && !active && last.detail && <p className="au-why">{last.detail}</p>}
      {open && <div className="au-more">
        <p className="au-prompt selectable">{a.prompt}</p>
        <div className="au-facts">
          <span>{model && <Logo brand={model.brand} size={14} />}{model?.name ?? a.modelKey.split(/[:/]/).pop()}</span>
          {a.space === 'code' && <span>{modeOf(a.access).label}{a.access !== 'read' && (a.worktree ? ', in a separate copy' : ', in your folder')}</span>}
          <span>{a.sameSession ? 'One session' : 'New session each run'}</span><span>Stops after {plural(a.maxMinutes, 'minute')}</span>
          <Button size="s" icon={<PencilLine size={13} />} onClick={onEdit}>Edit</Button>
        </div>
        <h3>History</h3>
        {runs.length ? <ul className="au-runs">{shown.map(r => <RunRow key={r.id} run={r} now={now} />)}</ul> : <p className="au-none">It has not run yet. Press the play button to try it.</p>}
        {runs.length > shown.length && <Button size="s" variant="ghost" onClick={() => setAll(true)}>Show all {runs.length} runs</Button>}
      </div>}
    </li>
  )
}

export default function AutomationsView() {
  const { list, runs, error, load } = useAutomations(), [form, setForm] = useState<Automation | null>(null), [open, setOpen] = useState<string | null>(null), [working, setWorking] = useState(false)
  const now = useNow(runs.some(isActive) ? 1000 : 20_000)
  const fresh = () => { const s = useStore.getState(), m = s.models.find(x => x.key === s.modelKey); return blank({ project: s.project?.path, modelKey: s.modelKey, effort: s.effort ?? m?.defaultEffort }) }
  const tray = useStore(s => s.settings?.keepInTray)
  const paused = pausedIn(list ?? []), on = (list ?? []).filter(a => a.enabled).length
  const all = async (f: typeof pauseAll) => { setWorking(true); await f(list ?? []); await load(); setWorking(false) }
  const examples = EXAMPLES.map(e => ({ label: e.name, onSelect: () => setForm(example(e, fresh())) }))
  return (
    <div className="au"><div className="au-page">
      <header className="au-head">
        <div><h1>Automations</h1><p>They run only while Conjunct is open or in the tray, and this PC is awake.</p></div>
        {!!list?.length && <div className="au-actions">
          <Button variant="ghost" icon={<Pause size={14} />} disabled={!on} loading={working} onClick={() => void all(pauseAll)}>Pause all</Button>
          <Menu align="end" label="Examples" trigger={<Button icon={<Lightbulb size={14} />}>Examples</Button>} items={examples} />
          <Button variant="primary" icon={<Plus size={15} />} onClick={() => setForm(fresh())}>New automation</Button>
        </div>}
      </header>
      {error && <div className="au-note is-bad" role="alert"><CircleAlert size={15} aria-hidden /><span>{error}</span><Button size="s" onClick={() => void load()}>Try again</Button></div>}
      {paused.length > 0 && <div className="au-note" role="status"><CirclePause size={15} aria-hidden /><span>{plural(paused.length, 'automation is', 'automations are')} paused. Runs that were already going finish normally.</span><Button size="s" icon={<Play size={13} />} loading={working} onClick={() => void all(resumeAll)}>Resume</Button></div>}
      {!list ? !error && <div className="au-wait"><Spinner size={18} label="Loading automations" /></div> : list.length ? (<>
        <ul className="au-list">{list.map(a => <Item key={a.id} a={a} runs={runs.filter(r => r.automationId === a.id)} now={now} open={open === a.id} onOpen={() => setOpen(open === a.id ? null : a.id)} onEdit={() => setForm(a)} onCopy={() => setForm(copyOf(a))} />)}</ul>
          {tray !== undefined && <div className="au-tray"><span><strong>Keep running when I close the window</strong><small>{tray ? 'While an automation is on, closing hides Conjunct in the tray. Right-click its icon there to quit.' : 'Closing the window quits Conjunct, and automations wait until you open it again.'}</small></span><Switch label="Keep running when I close the window" checked={tray} onChange={keepInTray => void useStore.getState().patchSettings({ keepInTray })} /></div>}
      </>) : <>
        <div className="au-empty"><Empty icon={<CalendarClock size={22} />} title="Let an AI do the routine work" body="Write the instructions once and choose when they run: at set times, when files change or when you open the app." action={<Button variant="primary" icon={<Plus size={15} />} onClick={() => setForm(fresh())}>New automation</Button>} /></div>
        <section><h2>Start from an example</h2><div className="au-cards">{EXAMPLES.map(e => <button key={e.name} type="button" onClick={() => setForm(example(e, fresh()))}><strong>{e.name}</strong><span>{e.about}</span><small>{describe(e.trigger)}</small></button>)}</div></section>
      </>}
      {form && <AutomationForm key={form.id || form.name} start={form} onClose={() => setForm(null)} />}
    </div></div>
  )
}
