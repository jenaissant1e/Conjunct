import './agents.css'
import { useEffect, useId, useState } from 'react'
import { ChevronDown, Code, CopyPlus, Drama, MessageCircle, MoreHorizontal, PencilLine, Plus, Trash2 } from 'lucide-react'
import { MODE_ICON } from '../chat/access'
import { EffortSlider } from '../chat/EffortSlider'
import { MODES, modeOf } from '../chat/logic/access'
import { ModelList } from '../chat/ModelPicker'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Access, Persona } from '../lib/types'
import { Button, confirm, cx, Dialog, Empty, IconButton, Logo, Menu, Popover, Select, Spinner, TextArea, TextField } from '../ui'
import { Face } from './PersonaPicker'
import { blankPersona, chatWith, COLORS, ICONS, loadPersonas, usePersonas } from './personas'

const st = () => useStore.getState()
const why = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : 'That did not work. Try again.')

function Form({ start, onClose }: { start: Persona; onClose: () => void }) {
  const [p, setP] = useState(start), [bad, setBad] = useState(''), [saving, setSaving] = useState(false), id = useId(), model = useStore(s => s.models.find(m => m.key === p.modelKey))
  const patch = (x: Partial<Persona>) => { setP(o => ({ ...o, ...x })); setBad('') }
  const close = async () => { if (!saving && (JSON.stringify(p) === JSON.stringify(start) || await confirm({ title: 'Discard your changes?', body: 'What you filled in is not saved.', action: 'Discard', danger: true }))) onClose() }
  const save = async () => { setSaving(true); setBad(''); try { const x = await api.personaSave(p); await loadPersonas(); st().toast(`${x.name} is saved.`, 'ok'); onClose() } catch (e) { setBad(why(e)); setSaving(false) } }
  return (
    <Dialog open onClose={() => void close()} title={start.id ? `Edit ${start.name}` : 'New agent'} width={620} footer={<>{bad && <span className="ag-bad" role="alert">{bad}</span>}<Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" type="submit" form={id} loading={saving} disabled={!p.name.trim() || !p.instructions.trim()}>{start.id ? 'Save' : 'Create'}</Button></>}>
      <form id={id} className="ag-form" onSubmit={e => { e.preventDefault(); void save() }}>
        <div className="ag-top"><Face p={p} size={54} /><div><TextField label="Name" value={p.name} maxLength={40} autoFocus placeholder="Reviewer" onChange={e => patch({ name: e.target.value })} /></div></div>
        <div className="ag-looks">
          <div role="radiogroup" aria-label="Colour">{COLORS.map(c => <button key={c} type="button" role="radio" aria-checked={p.color === c} aria-label={c} title={c} className="ag-dot" data-color={c} onClick={() => patch({ color: c })} />)}</div>
          <div role="radiogroup" aria-label="Picture">{Object.entries(ICONS).map(([k, I]) => <button key={k} type="button" role="radio" aria-checked={p.icon === k} aria-label={k} className="ag-icon" onClick={() => patch({ icon: k })}><I size={16} /></button>)}</div>
        </div>
        <TextField label="What it is for" value={p.description} maxLength={140} placeholder="Finds real mistakes in code" onChange={e => patch({ description: e.target.value })} />
        <TextArea label="Instructions" value={p.instructions} rows={8} placeholder="How should it work? What should it always or never do? What does a good answer look like?" onChange={e => patch({ instructions: e.target.value })} />
        <div className="ag-field"><span>AI</span><div className="ag-line">
          <Popover className="ch-models-pop" label="Choose an AI" trigger={<button type="button" className="ui-select ag-model" aria-label={model ? `AI: ${model.name}. Change` : 'AI: the one chosen in the chat. Change'}>{model && <Logo brand={model.brand} />}<span className="ui-select-label">{model?.name ?? (p.modelKey ? 'Its AI is not connected' : 'The one chosen in the chat')}</span><ChevronDown size={14} aria-hidden /></button>}>
            {shut => <ModelList value={p.modelKey ?? null} onPick={m => { patch({ modelKey: m.key, effort: m.defaultEffort }); shut() }} />}
          </Popover>
          {p.modelKey && <Button type="button" size="s" variant="ghost" onClick={() => patch({ modelKey: undefined, effort: undefined })}>Use any</Button>}
        </div></div>
        {model && model.efforts.length > 0 && <EffortSlider key={model.key} brand={model.brand} efforts={model.efforts} value={p.effort && model.efforts.includes(p.effort) ? p.effort : model.defaultEffort ?? model.efforts[0]} onChange={effort => patch({ effort })} />}
        <div className="ag-field"><span>What it may do in Code</span><Select<Access | 'keep'> label="What it may do in Code" value={p.access ?? 'keep'} options={[{ value: 'keep', label: 'Leave it as it is in the chat' }, ...MODES.filter(m => m.id !== 'full').map(m => ({ value: m.id, label: m.label, hint: m.text }))]} onChange={a => patch({ access: a === 'keep' ? undefined : a })} /></div>
      </form>
    </Dialog>
  )
}

function Card({ p, onEdit, onCopy }: { p: Persona; onEdit: () => void; onCopy: () => void }) {
  const model = useStore(s => s.models.find(m => m.key === p.modelKey)), Mode = p.access ? MODE_ICON[p.access] : null
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${p.name}?`, body: 'Chats that use it stay, and go on without its instructions.', action: 'Delete', danger: true }))) return
    await st().guard(async () => usePersonas.setState({ list: await api.personaDelete(p.id) }))
  }
  return (
    <li className="ag-card">
      <header><Face p={p} size={38} /><button type="button" className="ag-title" onClick={onEdit}><strong>{p.name}</strong><span>{p.description || p.instructions.slice(0, 90)}</span></button>
        <Menu align="end" label={p.name} trigger={<IconButton size="s" label={`More for ${p.name}`}><MoreHorizontal size={15} /></IconButton>} items={[{ label: 'Edit', icon: <PencilLine size={14} />, onSelect: onEdit }, { label: 'Duplicate', icon: <CopyPlus size={14} />, onSelect: onCopy }, 'sep', { label: 'Delete', icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove() }]} /></header>
      <div className="ag-facts"><span>{model ? <><Logo brand={model.brand} size={13} />{model.name}</> : p.modelKey ? 'Its AI is not connected' : 'Any AI'}</span>{p.access && Mode && <span><Mode size={13} aria-hidden />{modeOf(p.access).label}</span>}</div>
      <footer><Button size="s" icon={<MessageCircle size={13} />} onClick={() => void chatWith(p, 'chat')}>Chat</Button><Button size="s" icon={<Code size={13} />} onClick={() => void chatWith(p, 'code')}>Code</Button></footer>
    </li>
  )
}

export default function AgentsView() {
  const list = usePersonas(s => s.list), [form, setForm] = useState<Persona | null>(null)
  useEffect(() => { void loadPersonas() }, [])
  const copy = (p: Persona): Persona => ({ ...p, id: '', name: `${p.name} copy`.slice(0, 40) })
  return (
    <div className="ag"><div className="ag-page">
      <header className="ag-head"><div><h1>Agents</h1><p>An agent is an AI with a role you gave it. It works with every AI you connected, in Chat and Code.</p></div><Button variant="primary" icon={<Plus size={15} />} onClick={() => setForm(blankPersona())}>New agent</Button></header>
      {!list ? <div className="ag-wait"><Spinner size={18} label="Loading agents" /></div> : list.length ? <ul className={cx('ag-grid')}>{list.map(p => <Card key={p.id} p={p} onEdit={() => setForm(p)} onCopy={() => setForm(copy(p))} />)}</ul>
        : <Empty icon={<Drama size={22} />} title="No agents yet" body="Give an AI a role, such as a reviewer or a teacher, and use it in any chat." action={<Button variant="primary" onClick={() => setForm(blankPersona())}>New agent</Button>} />}
      <p className="ag-note">Agents inside a project folder (.opencode/agents) have their own button in Code, next to the message box.</p>
      {form && <Form key={form.id || form.name} start={form} onClose={() => setForm(null)} />}
    </div></div>
  )
}
