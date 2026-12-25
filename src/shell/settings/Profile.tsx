import '../../tools/tools.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { save as saveAs } from '@tauri-apps/plugin-dialog'
import { Copy, Download, ImagePlus, Pencil, Share } from 'lucide-react'
import { api, events } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { Profile as P, Settings, UsageStats } from '../../lib/types'
import { Activity, Bars } from '../../tools/charts'
import { cleanHandle, cumulative, dayLabel, duration, peakDay, weekly } from '../../tools/profile'
import { isoDay, plural, short } from '../../tools/usage'
import { Avatar, Button, Dialog, Logo, Segmented, Spinner, TextField } from '../../ui'
import { CropDialog } from '../ProfilePicture'
import { openSettings } from '../state'
import { change } from './common'
import { drawCard } from './profileCard'
import './profile.css'

const EVER = 3650
const st = () => useStore.getState()

function EditProfile({ p, open, onClose }: { p: P; open: boolean; onClose: () => void }) {
  const [name, setName] = useState(''), [handle, setHandle] = useState(''), [avatar, setAvatar] = useState<string | null>(null), [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false), pick = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) { setName(p.name === 'You' ? '' : p.name); setHandle(p.handle ?? ''); setAvatar(p.avatar) } }, [open])
  const save = async () => { setBusy(true); const ok = await change({ profile: { name: name.trim(), handle, avatar } }); setBusy(false); if (ok) onClose() }
  return (
    <>
      <Dialog open={open} onClose={onClose} title="Edit profile" width={420} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button></>}>
        <form className="pf-form" onSubmit={e => { e.preventDefault(); void save() }}>
          <div className="pf-form-pic">
            <button type="button" className="sh-profile-pic" aria-label="Choose a profile picture" onClick={() => pick.current?.click()}><Avatar size={84} as={{ name, avatar }} /><span aria-hidden><ImagePlus size={20} /></span></button>
            <div className="sh-row-btns"><Button size="s" onClick={() => pick.current?.click()}>{avatar ? 'Change picture' : 'Choose a picture'}</Button>{avatar && <Button size="s" variant="ghost" onClick={() => setAvatar(null)}>Remove</Button>}</div>
          </div>
          <TextField label="Display name" placeholder="How should the app address you?" maxLength={60} value={name} onChange={e => setName(e.target.value)} />
          <TextField label="Username" placeholder="Optional" value={handle} hint="Letters, numbers, dots, dashes and underscores. Shown on your profile card." spellCheck={false} onChange={e => setHandle(cleanHandle(e.target.value))} />
          <input ref={pick} type="file" accept="image/*" hidden onChange={e => { setFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
          <button type="submit" hidden />
        </form>
      </Dialog>
      <CropDialog file={file} onClose={() => setFile(null)} onDone={url => { setFile(null); setAvatar(url) }} />
    </>
  )
}

function CardDialog({ p, u, open, onClose }: { p: P; u: UsageStats; open: boolean; onClose: () => void }) {
  const [url, setUrl] = useState(''), blob = useRef<Blob | null>(null)
  useEffect(() => {
    if (!open) return
    let live = true, made = ''
    void st().guard(async () => { const b = await drawCard(p, u); if (!live) return; blob.current = b; setUrl(made = URL.createObjectURL(b)) })
    return () => { live = false; blob.current = null; setUrl(''); if (made) URL.revokeObjectURL(made) }
  }, [open, p, u])
  const copy = () => st().guard(async () => { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob.current! })]); st().toast('Card copied. Paste it anywhere.', 'ok') })
  const save = () => st().guard(async () => {
    const b = blob.current!, path = isTauri() ? await saveAs({ title: 'Save profile card', defaultPath: 'conjunct-profile.png', filters: [{ name: 'PNG picture', extensions: ['png'] }] }) : 'conjunct-profile.png'
    if (!path) return
    await api.profileCardSave(path, [...new Uint8Array(await b.arrayBuffer())]); st().toast('Card saved.', 'ok')
  })
  return (
    <Dialog open={open} onClose={onClose} title="Profile card" width={620} footer={<><Button icon={<Copy size={15} />} disabled={!url} onClick={() => void copy()}>Copy image</Button><Button variant="primary" icon={<Download size={15} />} disabled={!url} onClick={() => void save()}>Save image</Button></>}>
      <div className="pf-card">{url ? <img src={url} alt={`Profile card of ${p.name}`} /> : <Spinner size={20} label="Drawing the card" />}</div>
      <p className="sh-muted">Nothing is uploaded. The card shows your name, picture and totals, never your chats.</p>
    </Dialog>
  )
}

export function Profile({ s }: { s: Settings }) {
  const p = s.profile, models = useStore(x => x.models), [u, setU] = useState<UsageStats | null>(null), [err, setErr] = useState(''), [mode, setMode] = useState<'daily' | 'weekly' | 'total'>('daily'), [edit, setEdit] = useState(false), [card, setCard] = useState(false)
  const load = useCallback(() => { api.usageStats(EVER).then(x => { setU(x); setErr('') }, e => setErr(String(e))) }, [])
  useEffect(() => { load(); let t = 0; const off = events.usage(() => { clearTimeout(t); t = window.setTimeout(load, 400) }); return () => { clearTimeout(t); void off.then(f => f()) } }, [load])
  const named = p.name.trim() && p.name !== 'You', peak = u && peakDay(u.days), top = u?.byModel.filter(m => m.total > 0).slice(0, 3) ?? []
  const nameOf = (m?: string) => (m ? models.find(x => x.key === m)?.name ?? m : undefined)
  const facts: [string, string, string?][] = u ? [['Lifetime tokens', short(u.total.total)], ['Peak day', peak ? short(peak.total) : '–', peak ? dayLabel(peak.date) : undefined], ['Longest task', duration(u.longestMs)], ['Current streak', plural(u.streak, 'day')], ['Longest streak', plural(u.longestStreak, 'day')]] : []
  return (
    <div className="pf">
      <header className="pf-head" data-set="Your profile">
        <button type="button" className="sh-profile-pic" aria-label="Edit profile" onClick={() => setEdit(true)}><Avatar size={92} /><span aria-hidden><Pencil size={18} /></span></button>
        <h2 className="selectable">{named ? p.name : 'Add your name'}</h2>
        {p.handle && <p className="selectable">@{p.handle}</p>}
        <div className="pf-actions"><Button icon={<Pencil size={14} />} onClick={() => setEdit(true)}>Edit profile</Button><Button icon={<Share size={14} />} disabled={!u} onClick={() => setCard(true)}>Share</Button></div>
      </header>
      {err ? <div className="sh-blank" role="alert"><p>{err}</p><Button onClick={load}>Try again</Button></div> : !u ? <div className="pf-wait"><Spinner size={18} label="Counting" /></div> : <>
        <dl className="pf-facts" data-set="Your numbers">{facts.map(([k, v, more]) => <div key={k} title={more}><dd>{v}</dd><dt>{k}</dt></div>)}</dl>
        <section data-set="Token activity">
          <div className="pf-sec"><h3>Token activity</h3><Segmented label="Token activity" value={mode} onChange={setMode} options={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'total', label: 'Cumulative' }]} /></div>
          <div className="pf-chart">{mode === 'daily' ? <Activity days={u.days} today={isoDay(new Date())} nameOf={nameOf} /> : <Bars list={mode === 'weekly' ? weekly(u.days) : cumulative(u.days)} />}</div>
        </section>
        {top.length > 0 && <section data-set="Most used AIs">
          <div className="pf-sec"><h3>Most used AIs</h3><Button size="s" variant="ghost" onClick={() => openSettings('usage')}>All usage</Button></div>
          <ul className="pf-top">{top.map(m => <li key={m.modelKey}><Logo brand={m.brand} size={18} /><span>{m.name}</span><small>{short(m.total)} tokens</small><b>{Math.round(m.total / u.total.total * 100)}%</b></li>)}</ul>
        </section>}
      </>}
      <EditProfile p={p} open={edit} onClose={() => setEdit(false)} />
      {u && <CardDialog p={p} u={u} open={card} onClose={() => setCard(false)} />}
    </div>
  )
}
