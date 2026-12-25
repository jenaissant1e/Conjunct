import './presets.css'
import { useDeferredValue, useEffect, useId, useMemo, useState } from 'react'
import { Check, CopyPlus, Download, LibraryBig, Lock, PencilLine, Plus, Search, Trash2, Upload, X } from 'lucide-react'
import { api } from '../lib/api'
import type { Preset, PresetDraft, PresetImport } from '../lib/ipc'
import { useStore } from '../lib/store'
import { Button, confirm, cx, Dialog, Empty, IconButton, Spinner, TextArea, TextField } from '../ui'
import { applyPreset, exportPresets, importPresets, loadPresets, needPresets, useActivePreset, usePresets } from './library'
import { byTag, readTags, search } from './logic'

const app = useStore.getState
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { dateStyle: 'medium' }) }

function Form({ start, onClose }: { start: PresetDraft; onClose: () => void }) {
  const [d, setD] = useState(start), [tags, setTags] = useState(start.tags.join(', ')), [bad, setBad] = useState(''), [saving, setSaving] = useState(false), id = useId()
  const clean = d.title === start.title && d.body === start.body && tags === start.tags.join(', ')
  const close = async () => { if (!saving && (clean || (await confirm({ title: 'Discard your changes?', body: 'What you filled in is not saved.', action: 'Discard', danger: true })))) onClose() }
  const save = async () => {
    setSaving(true); setBad('')
    try {
      const l = await api.presetSave({ ...d, tags: readTags(tags) }), made = d.id ?? l[l.length - 1]?.id ?? null
      usePresets.setState({ list: l, picked: made }); onClose()
    } catch (e) { setBad(e instanceof Error ? e.message : String(e)); setSaving(false) }
  }
  return (
    <Dialog open onClose={() => void close()} title={start.id ? `Edit ${start.title}` : 'New preset'} width={620} footer={<>{bad && <span className="ag-bad" role="alert">{bad}</span>}<Button variant="ghost" onClick={() => void close()}>Cancel</Button><Button variant="primary" type="submit" form={id} loading={saving} disabled={!d.title.trim() || !d.body.trim()}>{start.id ? 'Save' : 'Create'}</Button></>}>
      <form id={id} className="pr-form" onSubmit={e => { e.preventDefault(); void save() }}>
        <TextField label="Title" value={d.title} maxLength={120} autoFocus placeholder="Strict reviewer" onChange={e => setD({ ...d, title: e.target.value })} />
        <TextArea label="System prompt" value={d.body} rows={10} placeholder="What should the AI always keep to in this chat?" onChange={e => setD({ ...d, body: e.target.value })} />
        <TextField label="Tags" hint="Separate them with commas." value={tags} placeholder="work, writing" onChange={e => setTags(e.target.value)} />
      </form>
    </Dialog>
  )
}

function Report({ r, onClose }: { r: PresetImport; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title="Import finished" footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <p>{r.added === 1 ? '1 preset was added.' : `${r.added} presets were added.`}{r.skipped > 0 && ` ${r.skipped} built-in ${r.skipped === 1 ? 'one was' : 'ones were'} already here.`}</p>
      {r.errors.length > 0 && <><p className="pr-bad">{r.errors.length === 1 ? '1 entry was left out:' : `${r.errors.length} entries were left out:`}</p><ul className="pr-errors">{r.errors.map(e => <li key={e.index}><b>{e.title || `Entry ${e.index + 1}`}</b> {e.message}</li>)}</ul></>}
    </Dialog>
  )
}

function Preview({ p, onEdit }: { p: Preset; onEdit: () => void }) {
  const on = useActivePreset()?.id === p.id, chat = useStore(s => !!s.session)
  const copy = () => app().guard(async () => { const l = await api.presetDuplicate(p.id); usePresets.setState({ list: l, picked: l[l.length - 1]?.id ?? null }) })
  const remove = async () => {
    if (!(await confirm({ title: `Delete “${p.title}”?`, body: 'Chats that use it stay, and go on without it.', action: 'Delete preset', danger: true }))) return
    await app().guard(async () => usePresets.setState({ list: await api.presetDelete(p.id), picked: null }))
  }
  return (
    <article className="pr-preview" aria-label={p.title}>
      <header><h2>{p.title}</h2>{p.builtin && <span className="pr-lock" title="Duplicate it to make your own version"><Lock size={12} aria-hidden />Built in</span>}</header>
      <p className="pr-facts">{p.tags.map(t => <span key={t} className="pr-tag">{t}</span>)}{!p.builtin && day(p.updated_at) && <span>Changed {day(p.updated_at)}</span>}</p>
      <div className="pr-acts">
        {on ? <Button icon={<X size={14} />} onClick={() => void applyPreset(null)}>Detach from this chat</Button> : <Button variant="primary" icon={<Check size={14} />} onClick={() => void applyPreset(p.id)}>{chat ? 'Use in this chat' : 'Use in the next chat'}</Button>}
        <Button icon={<CopyPlus size={14} />} onClick={() => void copy()}>Duplicate</Button>
        {!p.builtin && <><Button icon={<PencilLine size={14} />} onClick={onEdit}>Edit</Button><IconButton label="Delete preset" onClick={() => void remove()}><Trash2 size={15} /></IconButton></>}
      </div>
      <pre className="pr-body">{p.body}</pre>
    </article>
  )
}

export default function PresetsView() {
  const list = usePresets(s => s.list), error = usePresets(s => s.error), picked = usePresets(s => s.picked), active = useActivePreset(), [query, setQuery] = useState(''), q = useDeferredValue(query)
  const [form, setForm] = useState<PresetDraft | null>(null), [report, setReport] = useState<PresetImport | null>(null)
  useEffect(needPresets, [])
  const groups = useMemo(() => byTag(search(list ?? [], q)), [list, q]), now = list?.find(p => p.id === picked) ?? (q ? undefined : active) ?? groups[0]?.[1][0]
  const bring = async () => { const r = await importPresets(); if (r) setReport(r) }
  return (
    <div className="pr">
      <header className="pr-head"><div><h1>Prompt library</h1><p>Use a preset as the system prompt of a chat. It counts from your next message on.</p></div>
        <div className="pr-acts"><Button icon={<Download size={14} />} onClick={() => void bring()}>Import</Button><Button icon={<Upload size={14} />} onClick={() => void exportPresets()}>Export</Button><Button variant="primary" icon={<Plus size={15} />} onClick={() => setForm({ title: '', body: '', tags: [] })}>New preset</Button></div>
      </header>
      {error ? <div className="pr-wait" role="alert"><p>{error}</p><Button onClick={() => void loadPresets()}>Try again</Button></div> : !list ? <div className="pr-wait"><Spinner size={18} label="Loading presets" /></div> : (
        <div className="pr-cols">
          <div className="pr-side">
            <div className="sh-search"><Search size={14} /><input aria-label="Search presets" placeholder="Search presets" value={query} spellCheck={false} onChange={e => setQuery(e.target.value)} />{query && <IconButton label="Clear" size="s" onClick={() => setQuery('')}><X size={13} /></IconButton>}</div>
            <div className="pr-list">
              {groups.map(([tag, l]) => <section key={tag} aria-label={tag}><h3>{tag}</h3>{l.map(p => (
                <button key={p.id} type="button" className={cx('pr-item', p === now && 'is-active')} aria-current={p === now || undefined} onClick={() => usePresets.setState({ picked: p.id })}><span>{p.title}</span>{p.id === active?.id && <Check size={14} aria-label="In use" />}{p.builtin && <Lock size={12} aria-label="Built in" />}</button>
              ))}</section>)}
              {!groups.length && <p className="sh-none">Nothing matches “{query.trim()}”.</p>}
            </div>
          </div>
          {now ? <Preview key={now.id} p={now} onEdit={() => setForm({ id: now.id, title: now.title, body: now.body, tags: now.tags })} /> : <Empty icon={<LibraryBig size={22} />} title="No preset chosen" body="Pick one on the left to read it." />}
        </div>
      )}
      {form && <Form key={form.id ?? 'new'} start={form} onClose={() => setForm(null)} />}
      {report && <Report r={report} onClose={() => setReport(null)} />}
    </div>
  )
}
