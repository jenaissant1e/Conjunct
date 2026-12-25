import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { EffortSlider } from '../chat/EffortSlider'
import { ChevronDown, FolderPlus, TriangleAlert } from 'lucide-react'
import { MODE_ICON } from '../chat/access'
import { accessNote, MODES } from '../chat/logic/access'
import { ModelList } from '../chat/ModelPicker'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Access, Automation, Trigger } from '../lib/types'
import { pickFolder } from '../tools/pick'
import { Button, confirm, cx, Dialog, Logo, Popover, Segmented, Select, Switch, TextArea, TextField } from '../ui'
import { text } from './data'
import { DAYS, freshTrigger, fromField, isTimed, problems, toField, UNIT, unitOf, WEEK, when, type Field, type Unit } from './logic'

const STARTS: { value: Trigger['type']; label: string }[] = [
  { value: 'weekly', label: 'On certain days' }, { value: 'interval', label: 'Every so often' }, { value: 'once', label: 'Once' },
  { value: 'files', label: 'When files change' }, { value: 'startup', label: 'When Conjunct opens' }, { value: 'manual', label: 'Only when I press Run' },
]
/** What each mode means when nobody is watching. */
const ALONE: Partial<Record<Access, string>> = { ask: 'The run waits for you until its time limit.', edits: 'Commands wait for you until the time limit.' }
const askFull = (name: string) => confirm({ title: 'Run unattended with full access?', action: 'Give full access', danger: true, body: <>
  <p>{name.trim() ? `“${name.trim()}”` : 'This automation'} will change and delete files and run any command on this PC, by itself, without anyone checking first. A wrong or misled AI could delete your files or send them somewhere.</p>
  <p>A separate copy protects only the project’s files, not the rest of the PC. Your deny and ask rules still count.</p>
</> })

function Row({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return <div className="au-field" role="group" aria-label={label}><span className="au-label">{label}</span>{children}{(error || hint) && <div className={cx('ui-hint', error && 'is-bad')} role={error ? 'alert' : undefined}>{error || hint}</div>}</div>
}
function Toggle({ label, body, checked, onChange }: { label: string; body: string; checked: boolean; onChange: (b: boolean) => void }) {
  return <div className="au-toggle"><div><b>{label}</b><small>{body}</small></div><Switch label={label} checked={checked} onChange={onChange} /></div>
}

function When({ value: t, onChange, error }: { value: Trigger; onChange: (t: Trigger) => void; error?: string }) {
  const [unit, setUnit] = useState<Unit>(() => (t.type === 'interval' ? unitOf(t.everyMinutes) : 'hours'))
  const [next, setNext] = useState<number[]>([]), key = JSON.stringify(t)
  useEffect(() => {
    let on = true
    if (error || !isTimed(t)) { setNext([]); return }
    const wait = setTimeout(() => { api.automationPreview(t).then(l => { if (on) setNext(l) }, () => { if (on) setNext([]) }) }, 200)
    return () => { on = false; clearTimeout(wait) }
  }, [key, error])
  return (
    <Row label="When it runs" error={error} hint={t.type === 'files' ? 'Files inside the project. Starts after 30 seconds without changes, and never because of an automation’s own edits.' : next.length ? <span className="au-next">Next: {next.map((n, i) => <span key={n}>{when(n)}{i < next.length - 1 && ' · '}</span>)}</span> : undefined}>
      <div className="au-line">
        <Select label="When it runs" value={t.type} options={STARTS} onChange={k => { const f = freshTrigger(k); if (f.type === 'interval') setUnit(unitOf(f.everyMinutes)); onChange(f) }} />
        {t.type === 'once' && <TextField type="datetime-local" aria-label="Day and time" value={t.at ? toField(t.at) : ''} min={toField(Date.now())} onChange={e => onChange({ ...t, at: fromField(e.target.value) })} />}
        {t.type === 'interval' && <>
          <TextField className="au-num" type="number" min={1} aria-label="How often" value={Number.isFinite(t.everyMinutes) ? String(t.everyMinutes / UNIT[unit]) : ''} onChange={e => onChange({ ...t, everyMinutes: e.target.value ? Math.round(Number(e.target.value) * UNIT[unit]) : NaN })} />
          <Select<Unit> label="Unit" value={unit} options={[{ value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' }]} onChange={u => { onChange({ ...t, everyMinutes: Math.round((t.everyMinutes / UNIT[unit]) * UNIT[u]) }); setUnit(u) }} />
        </>}
        {t.type === 'weekly' && <>
          <div className="au-days" role="group" aria-label="Days">{WEEK.map(d => { const on = t.days.includes(d); return <button key={d} type="button" aria-pressed={on} aria-label={DAYS[d]} title={DAYS[d]} onClick={() => onChange({ ...t, days: on ? t.days.filter(x => x !== d) : [...t.days, d].sort() })}>{DAYS[d].slice(0, 2)}</button> })}</div>
          <TextField type="time" aria-label="Time" value={t.time} onChange={e => onChange({ ...t, time: e.target.value })} />
        </>}
        {t.type === 'files' && <TextField className="au-grow au-code" aria-label="Files to watch" placeholder="src/**/*.ts" value={t.glob} onChange={e => onChange({ ...t, glob: e.target.value })} />}
      </div>
    </Row>
  )
}

export function AutomationForm({ start, onClose }: { start: Automation; onClose: () => void }) {
  const [a, setA] = useState(start), [tried, setTried] = useState(false), [saving, setSaving] = useState(false), [failed, setFailed] = useState('')
  // Full access that was already confirmed for this automation is not asked again.
  const fullOk = useRef(!!start.id && start.access === 'full'), form = useRef<HTMLFormElement>(null), formId = useId()
  const projects = useStore(s => s.projects), project = useStore(s => s.project), model = useStore(s => s.models.find(m => m.key === a.modelKey)), undo = useStore(s => s.settings?.capabilities?.checkpoints !== false)
  const patch = (p: Partial<Automation>) => { setA(x => ({ ...x, ...p })); setFailed('') }
  const code = a.space === 'code', bad = problems(a), show = (f: Field) => (tried ? bad[f] : undefined)
  // A time that is wrong the moment it is typed is worth saying at once; an empty form is not.
  const badTime = bad.trigger
  const paths = [...new Set([...projects.map(p => p.path), ...(a.project ? [a.project] : [])])]

  const close = async () => { if (saving) return; if (JSON.stringify(a) === JSON.stringify(start) || await confirm({ title: 'Discard your changes?', body: 'What you filled in is not saved.', action: 'Discard', danger: true })) onClose() }
  const pickMode = async (access: Access) => { if (access === 'full' && a.access !== 'full' && !fullOk.current) { if (!await askFull(a.name)) return; fullOk.current = true } patch({ access }) }
  const addFolder = async () => {
    const path = await pickFolder('Choose the project folder'); if (!path) return
    try {
      const p = await api.projectOpen(path)
      // Opening a project also moves the file watching to it: put it back on the one that is open.
      if (project && project.path !== p.path) await api.projectOpen(project.path)
      useStore.setState(s => ({ projects: [...s.projects.filter(x => x.path !== p.path), p] })); patch({ project: p.path })
    } catch (e) { setFailed(text(e)) }
  }
  const save = async () => {
    setTried(true)
    if (Object.keys(bad).length) return void requestAnimationFrame(() => form.current?.querySelector('.ui-hint.is-bad')?.closest('.ui-field, .au-field')?.querySelector<HTMLElement>('input, textarea, button')?.focus())
    if (code && a.access === 'full' && !fullOk.current) { if (!await askFull(a.name)) return; fullOk.current = true }
    setSaving(true); setFailed('')
    try {
      const saved = await api.automationSave({ ...a, name: a.name.trim(), effort: model?.efforts.includes(a.effort ?? '') ? a.effort : undefined, ...(code ? {} : { project: undefined, access: 'read' as const, worktree: false }) })
      useStore.getState().toast(start.id ? `${saved.name} is saved.` : `${saved.name} is ready.`, 'ok'); onClose()
    } catch (e) { setFailed(text(e)); setSaving(false) }
  }
  return (
    <Dialog open onClose={() => void close()} title={start.id ? 'Edit automation' : 'New automation'} width={640} footer={<>
      {failed && <span className="au-failed" role="alert">{failed}</span>}
      <Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" type="submit" form={formId} loading={saving}>{start.id ? 'Save' : 'Create'}</Button>
    </>}>
      <form id={formId} ref={form} className="au-form" noValidate onSubmit={e => { e.preventDefault(); void save() }}>
        <TextField label="Name" value={a.name} maxLength={80} autoFocus placeholder="Morning overview" error={show('name')} onChange={e => patch({ name: e.target.value })} />
        <TextArea label="What the AI should do" value={a.prompt} rows={4} error={show('prompt')} placeholder="Write it as you would in a chat. The AI can’t ask you back, so say what a good answer looks like." onChange={e => patch({ prompt: e.target.value })} />
        <div className="au-pair">
          <Row label="Where" hint={code ? undefined : 'Chat never touches files.'}><Segmented label="Where" value={a.space} options={[{ value: 'chat', label: 'Chat' }, { value: 'code', label: 'Code' }]} onChange={space => patch({ space, ...(space === 'code' && !a.project ? { project: project?.path } : {}), ...(space === 'code' && start.space === 'chat' ? { worktree: true } : {}) })} /></Row>
          {code && <Row label="Project folder" error={show('project')}><div className="au-line">
            <Select className="au-grow" label="Project folder" value={a.project} placeholder="Choose a folder" options={paths.map(p => ({ value: p, label: projects.find(x => x.path === p)?.name ?? p, hint: p }))} disabled={!paths.length} onChange={p => patch({ project: p })} />
            <Button icon={<FolderPlus size={15} />} onClick={() => void addFolder()}>Other folder</Button></div></Row>}
        </div>
        <Row label="AI" error={show('model')}><div className="au-line">
          <Popover className="ch-models-pop" label="Choose an AI" trigger={<button type="button" className="ui-select au-model" aria-label={model ? `AI: ${model.name}. Change` : 'Choose an AI'}>{model && <Logo brand={model.brand} />}<span className="ui-select-label">{model?.name ?? (a.modelKey ? a.modelKey.split(/[:/]/).pop() : 'Choose an AI')}</span><ChevronDown size={14} /></button>}>
            {shut => <ModelList value={a.modelKey || null} onPick={m => { patch({ modelKey: m.key, effort: m.efforts.includes(a.effort ?? '') ? a.effort : m.defaultEffort }); shut() }} />}
          </Popover>
          {!!model?.efforts.length && <EffortSlider key={model.key} brand={model.brand} efforts={model.efforts} value={a.effort && model.efforts.includes(a.effort) ? a.effort : model.defaultEffort ?? model.efforts[0]} onChange={effort => patch({ effort })} />}
        </div></Row>
        <When value={a.trigger} error={badTime} onChange={trigger => patch({ trigger })} />
        {code && <Row label="What it may do"><div className="au-modes" role="radiogroup" aria-label="What it may do" onKeyDown={e => {
          const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0; if (!d) return
          // Arrows move the focus only: a mode is chosen on purpose, with Space or Enter.
          e.preventDefault(); const l = [...e.currentTarget.querySelectorAll('button')]; l[(l.indexOf(document.activeElement as HTMLButtonElement) + d + l.length) % l.length]?.focus()
        }}>{MODES.map(m => { const Icon = MODE_ICON[m.id], on = m.id === a.access; return (
          <button key={m.id} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={cx(m.id === 'full' && 'au-full')} onClick={() => void pickMode(m.id)}><Icon size={16} aria-hidden /><span><b>{m.label}</b><small>{[m.text, ALONE[m.id], accessNote(m.id, model?.provider, undo)].filter(Boolean).join(' ')}</small></span></button>
        ) })}</div></Row>}
        {code && a.access === 'full' && <p className="au-warn"><TriangleAlert size={15} aria-hidden /><span>Runs any command on this PC without asking, also when you are away.</span></p>}
        <div className="au-toggles">
          {code && a.access !== 'read' && <Toggle label="Work in a separate copy" body={a.worktree ? 'Your folder stays as it is. You merge the changes when you like them.' : 'It edits your project folder directly.'} checked={a.worktree} onChange={worktree => patch({ worktree })} />}
          <Toggle label="Keep one session" body={a.sameSession ? 'Every run continues the same session, so the AI remembers earlier runs.' : 'Every run starts a new session.'} checked={a.sameSession} onChange={sameSession => patch({ sameSession })} />
          {isTimed(a.trigger) && <Toggle label="Catch up" body="Runs once if the time passed while Conjunct was closed or the PC was asleep." checked={a.catchUp} onChange={catchUp => patch({ catchUp })} />}
          <div className="au-toggle"><div><b>Time limit</b><small className={cx(show('limit') && 'is-bad')}>{show('limit') ?? 'A run that takes longer is stopped.'}</small></div><TextField className="au-num" type="number" min={1} max={240} aria-label="Time limit in minutes" value={Number.isFinite(a.maxMinutes) ? String(a.maxMinutes) : ''} onChange={e => patch({ maxMinutes: e.target.value ? Number(e.target.value) : NaN })} /><span className="au-unit">minutes</span></div>
        </div>
      </form>
    </Dialog>
  )
}
