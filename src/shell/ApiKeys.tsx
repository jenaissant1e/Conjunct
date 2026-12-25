import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, KeyRound, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { ApiDraft, ApiKind, ApiModel, Brand, OwnApi } from '../lib/types'
import { Button, confirm, cx, Dialog, IconButton, Logo, Select, Spinner, TextField } from '../ui'
import { useCosts } from '../chat/Cost'
import { money } from '../chat/logic/limits'
import { openWeb } from './state'
import { brandOf, isLocal, KINDS, PRESETS, type Preset } from './apis'

const st = () => useStore.getState()
const why = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : 'That did not work. Try again.')
/** More than this and ticking everything would bury the other AIs in the list. */
const MANY = 25

function Form({ start, preset, onClose, onSaved, onBack }: { start: OwnApi | null; preset: Preset | null; onClose: () => void; onSaved: (l: OwnApi[]) => void; onBack?: () => void }) {
  const [name, setName] = useState(start?.name ?? preset?.name ?? ''), [kind, setKind] = useState<ApiKind>(start?.kind ?? preset?.kind ?? 'openai')
  const [url, setUrl] = useState(start?.baseUrl ?? preset?.url ?? ''), [key, setKey] = useState('')
  const [found, setFound] = useState<ApiModel[]>(start?.models ?? []), [on, setOn] = useState<string[]>(start?.models.map(m => m.id) ?? [])
  const [q, setQ] = useState(''), [own, setOwn] = useState(''), [cap, setCap] = useState(start?.cap ? String(start.cap) : ''), [work, setWork] = useState<'test' | 'save' | null>(null), [bad, setBad] = useState(''), [good, setGood] = useState('')
  const custom = !preset || !preset.url, local = isLocal(url), ready = !!url.trim() && (local || !!key.trim() || !!start?.hasKey || custom)
  const draft = (models: ApiModel[]): ApiDraft => ({ id: start?.id, name, kind, baseUrl: url, key: key.trim() || undefined, models, cap: Number(cap) > 0 ? Number(cap) : undefined })
  const price = (id: string, k: 'input' | 'output', v: string) => setFound(l => l.map(m => (m.id !== id ? m : { ...m, price: v === '' && !m.price ? undefined : { input: 0, output: 0, ...m.price, [k]: Math.max(0, Number(v) || 0) } })))
  const shown = useMemo(() => found.filter(m => `${m.name} ${m.id}`.toLowerCase().includes(q.trim().toLowerCase())), [found, q])
  const test = async () => {
    setWork('test'); setBad(''); setGood('')
    try {
      const l = await api.apiModels(draft([]))
      const kept = found.filter(m => on.includes(m.id) && !l.some(x => x.id === m.id))
      setFound([...kept, ...l])
      if (!on.length && l.length <= MANY) setOn(l.map(m => m.id))
      setGood(l.length ? `It works. ${l.length} ${l.length === 1 ? 'model' : 'models'} found.` : 'It answered, but listed no models. Type a model name below.')
    } catch (e) { setBad(why(e)) }
    setWork(null)
  }
  const add = () => { const id = own.trim(); if (!id || /\s/.test(id)) return; if (!found.some(m => m.id === id)) setFound([{ id, name: id }, ...found]); if (!on.includes(id)) setOn([...on, id]); setOwn('') }
  const save = async () => {
    setWork('save'); setBad('')
    try { onSaved(await api.apiSave(draft(found.filter(m => on.includes(m.id))))); onClose() } catch (e) { setBad(why(e)); setWork(null) }
  }
  return (
    <Dialog open onClose={onClose} title={start ? `Change ${start.name}` : preset?.url ? `Connect ${preset.name}` : 'Connect any API'} width={520} footer={<>
      {onBack && <Button variant="ghost" onClick={onBack}>Back</Button>}
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={work === 'save'} disabled={!!work || !on.length || !name.trim() || !ready} onClick={() => void save()}>{start ? 'Save' : 'Add'}{on.length ? ` ${on.length} ${on.length === 1 ? 'model' : 'models'}` : ''}</Button>
    </>}>
      <div className="sh-api-form">
        {(custom || start) && <TextField label="Name" value={name} maxLength={60} placeholder="My AI service" onChange={e => setName(e.target.value)} />}
        {(custom || local || start) && <TextField label="Address" value={url} placeholder="https://api.example.com/v1" hint="Called “base URL” in the service's instructions. It usually ends in /v1." onChange={e => { setUrl(e.target.value); setGood('') }} />}
        {(custom || start) && <div className="ui-field"><label>Type</label><Select label="Type" value={kind} options={KINDS} onChange={setKind} /></div>}
        <TextField label={local || custom ? 'API key (leave empty if it needs none)' : 'API key'} type="password" value={key} placeholder={start?.hasKey ? 'Saved. Type a new one to replace it.' : 'Paste your key'} autoFocus={!custom}
          hint={<>Kept in Windows Credential Manager on this PC and sent only to this service.{preset?.keys && <> <button type="button" className="sh-link" onClick={() => void openWeb(preset.keys!)}>Get a key <ExternalLink size={11} /></button></>}</>}
          onChange={e => { setKey(e.target.value); setGood('') }} onKeyDown={e => { if (e.key === 'Enter' && ready && !work) void test() }} />
        <div className="sh-api-test"><Button size="s" loading={work === 'test'} disabled={!ready || !!work} onClick={() => void test()}>Test and find models</Button>{good && <span className="is-ok" role="status">{good}</span>}</div>
        {bad && <p className="sh-api-bad selectable" role="alert">{bad}</p>}
        {found.length > 0 && (
          <div className="sh-api-models">
            <div className="sh-api-models-head"><span>{on.length} of {found.length} chosen</span><button type="button" className="sh-link" onClick={() => setOn(on.length ? [] : found.map(m => m.id))}>{on.length ? 'Choose none' : 'Choose all'}</button></div>
            {found.length > 8 && <TextField icon={<Search size={14} />} aria-label="Search models" placeholder="Search models" value={q} onChange={e => setQ(e.target.value)} />}
            <ul>{shown.map(m => (
              <li key={m.id}><label><input type="checkbox" checked={on.includes(m.id)} onChange={e => setOn(e.target.checked ? [...on, m.id] : on.filter(x => x !== m.id))} /><Logo brand={brandOf(m.id)} size={15} /><span>{m.name || m.id}</span>{m.name && m.name !== m.id && <small>{m.id}</small>}</label>{on.includes(m.id) && !local && <span className="sh-api-price"><span>$</span><input type="number" min={0} step="any" aria-label={`Price for text ${m.name || m.id} reads, dollars per million tokens`} title="Reads: dollars per million tokens" placeholder="in" value={m.price?.input ?? ''} onChange={e => price(m.id, 'input', e.target.value)} /><span>/ $</span><input type="number" min={0} step="any" aria-label={`Price for text ${m.name || m.id} writes, dollars per million tokens`} title="Writes: dollars per million tokens" placeholder="out" value={m.price?.output ?? ''} onChange={e => price(m.id, 'output', e.target.value)} /></span>}</li>
            ))}{!shown.length && <li className="sh-muted">No model matches that.</li>}</ul>
          </div>
        )}
        <div className="sh-api-own"><TextField aria-label="Model name" placeholder="Or type a model name yourself" value={own} onChange={e => setOwn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} /><Button size="s" disabled={!own.trim()} onClick={add}>Add</Button></div>
        {!local && <TextField label="Most to spend per month, in dollars (optional)" type="number" min={0} step="any" value={cap} placeholder="No limit" hint="Conjunct stops using this service when the month's replies reach it. It counts with the prices above, per million tokens read / written, so check them." onChange={e => setCap(e.target.value)} />}
      </div>
    </Dialog>
  )
}

export function ApiKeys() {
  const [list, setList] = useState<OwnApi[] | null>(null), [pick, setPick] = useState(false), [form, setForm] = useState<{ start: OwnApi | null; preset: Preset | null } | null>(null)
  const oc = useStore(s => s.providers.find(p => p.id === 'opencode')), missing = oc?.state === 'notInstalled', models = useStore(s => s.models)
  const costs = useCosts()
  useEffect(() => { void st().guard(async () => setList(await api.apisList())) }, [])
  const remove = async (a: OwnApi) => {
    if (!(await confirm({ title: `Remove ${a.name}?`, body: 'Its key is deleted from this PC and its models leave the list. Your chats stay.', action: 'Remove', danger: true }))) return
    await st().guard(async () => setList(await api.apiRemove(a.id)))
  }
  return (
    <section className="sh-apis" aria-labelledby="sh-apis-h">
      <div className="sh-apis-head"><div><h2 id="sh-apis-h">Your API keys</h2><p>Use any AI service with your own key, or models running on your own PC. They work in Chat and Code.</p></div><Button size="s" variant="primary" icon={<Plus size={14} />} onClick={() => setPick(true)}>Add API</Button></div>
      {missing && !!list?.length && <p className="sh-api-bad">These run through the free OpenCode program, which isn't on this PC yet. <button type="button" className="sh-link" onClick={() => void openWeb('https://opencode.ai/download')}>Get OpenCode</button></p>}
      {!list ? <div className="sh-conns sh-wait"><Spinner size={15} />Loading</div> : list.length ? (
        <ul className="sh-conns">{list.map(a => {
          const live = models.filter(m => m.id.startsWith(`${a.id}/`)).length, p = PRESETS.find(x => x.url && a.baseUrl.startsWith(x.url))
          return (
            <li key={a.id} className="sh-conn"><div className="sh-conn-head">
              <button type="button" className="sh-conn-main" onClick={() => setForm({ start: a, preset: null })}>
                <span className="sh-conn-logo"><Logo brand={p?.brand ?? brandOf(a.models[0]?.id ?? '')} size={22} /></span>
                <span className="sh-conn-text"><span className="sh-conn-name">{a.name}</span><span className={cx('sh-conn-state', live > 0 && 'is-ok')}>{live ? `Ready, ${live} ${live === 1 ? 'model' : 'models'}` : missing ? 'Needs OpenCode' : oc && !oc.enabled ? 'OpenCode is switched off above' : oc?.state === 'error' ? 'OpenCode is not working' : 'Getting ready'}</span></span>
              </button>
              {(!!costs?.apis[a.id] || a.cap) && <span className={cx('sh-api-spent', !!a.cap && (costs?.apis[a.id] ?? 0) >= a.cap && 'is-over')} title="Worked out from tokens and prices">{money(costs?.apis[a.id] ?? 0)}{a.cap ? ` of $${a.cap}` : ''} this month</span>}
              <IconButton label={`Change ${a.name}`} onClick={() => setForm({ start: a, preset: null })}><Pencil size={15} /></IconButton>
              <IconButton label={`Remove ${a.name}`} onClick={() => void remove(a)}><Trash2 size={15} /></IconButton>
            </div></li>
          )
        })}</ul>
      ) : <button type="button" className="sh-api-empty" onClick={() => setPick(true)}><KeyRound size={18} /><span><b>Add your first key</b><small>OpenAI, Anthropic, Google, OpenRouter, Groq, Ollama and any other</small></span></button>}
      <Dialog open={pick} onClose={() => setPick(false)} title="Which service?" width={560}>
        {missing && <p className="sh-api-bad">Your keys run through the free OpenCode program, which isn't on this PC yet. <button type="button" className="sh-link" onClick={() => void openWeb('https://opencode.ai/download')}>Get OpenCode</button></p>}
        <div className="sh-api-grid">{PRESETS.map(p => (
          <button key={p.name} type="button" onClick={() => { setPick(false); setForm({ start: null, preset: p }) }}><Logo brand={p.brand as Brand} size={20} /><span><b>{p.name}</b><small>{p.text}</small></span></button>
        ))}</div>
      </Dialog>
      {form && <Form key={form.start?.id ?? form.preset?.name} {...form} onClose={() => setForm(null)} onSaved={setList} onBack={form.start ? undefined : () => { setForm(null); setPick(true) }} />}
    </section>
  )
}
