import './year.css'
import { useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { save as saveAs } from '@tauri-apps/plugin-dialog'
import { ArrowLeft, ArrowRight, Award, Copy, Download, Lock } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { UsageStats } from '../lib/types'
import { shoot } from '../share/shot'
import { dayLabel } from '../tools/profile'
import { plural, short } from '../tools/usage'
import { AppIcon } from '../ui/Mark'
import { Avatar, Button, Dialog } from '../ui'
import { badges, won, type Year, yearIn, yearOf } from './logic'

const st = () => useStore.getState()
const month = (m: number, how: 'long' | 'narrow' = 'long') => new Date(2026, m, 1).toLocaleDateString(undefined, { month: how }), weekday = (d: number) => new Date(2026, 1, 1 + d).toLocaleDateString(undefined, { weekday: 'long' })
function pages(y: Year): { small: string; big: string; text: string }[] {
  return [
    { small: `Your ${y.year}`, big: `${short(y.tokens)} tokens`, text: `went back and forth between you and your AIs. That is about ${short(Math.round(y.tokens * .75))} words.` },
    { small: 'You showed up', big: plural(y.days, 'day'), text: y.streak > 1 ? `Your longest streak was ${plural(y.streak, 'day')} in a row.` : 'Every one of them counts.' },
    ...(y.ai ? [{ small: 'Your favourite', big: y.ai.name, text: `It was your most used AI on ${plural(y.ai.days, 'day')}, ${y.ai.share}% of the time${y.ais > 1 ? `. In all, ${y.ais} different AIs led a day` : ''}.` }] : []),
    { small: 'Your busiest month', big: month(y.month), text: `${short(y.months[y.month])} tokens in one month. And ${weekday(y.weekday)} was your day.` },
    ...(y.best ? [{ small: 'Your biggest day', big: dayLabel(y.best.date), text: `${short(y.best.total)} tokens in a single day.` }] : []),
  ]
}
const Bars = ({ y }: { y: Year }) => { const most = Math.max(...y.months); return <div className="yr-bars" aria-hidden>{y.months.map((v, i) => <span key={i}><i style={{ height: `${v ? 6 + 94 * v / most : 2}%` }} className={i === y.month ? 'is-top' : ''} /><b>{month(i, 'narrow')}</b></span>)}</div> }

export function YearReview({ u, open, onClose }: { u: UsageStats; open: boolean; onClose: () => void }) {
  const y = yearIn(u, yearOf()), [at, setAt] = useState(0), [busy, setBusy] = useState(''), card = useRef<HTMLDivElement>(null), p = useStore(s => s.settings?.profile)
  useEffect(() => { if (open) setAt(0) }, [open])
  if (!y) return null
  const l = pages(y), last = at === l.length, name = p?.name && p.name !== 'You' ? p.name : ''
  const give = (how: 'copy' | 'save') => async () => { setBusy(how); await st().guard(async () => {
    if (how === 'copy') { await navigator.clipboard.write([new ClipboardItem({ 'image/png': shoot(card.current!) })]); return st().toast('Picture copied. Paste it anywhere.', 'ok') }
    const file = `conjunct-${y.year}.png`, b = await shoot(card.current!), path = isTauri() ? await saveAs({ title: 'Save picture', defaultPath: file, filters: [{ name: 'PNG picture', extensions: ['png'] }] }) : file
    if (path) { await api.profileCardSave(path, [...new Uint8Array(await b.arrayBuffer())]); st().toast('Picture saved.', 'ok') } }); setBusy('') }
  return <Dialog open={open} onClose={onClose} title={`Your ${y.year}`} width={620} footer={<><Button variant="ghost" icon={<ArrowLeft size={15} />} disabled={!at} onClick={() => setAt(at - 1)}>Back</Button><span className="tl-grow" />{last ? <><Button icon={<Copy size={15} />} loading={busy === 'copy'} disabled={!!busy} onClick={() => void give('copy')()}>Copy picture</Button><Button variant="primary" icon={<Download size={15} />} loading={busy === 'save'} disabled={!!busy} onClick={() => void give('save')()}>Save picture</Button></> : <Button variant="primary" onClick={() => setAt(at + 1)}>{at === l.length - 1 ? 'All in one picture' : 'Next'}<ArrowRight size={15} /></Button>}</>}>
    {last ? <div className="yr-card" ref={card}><header><Avatar size={44} /><span><b>{name || 'My year with AI'}</b><small>{y.year} in review</small></span><AppIcon size={34} /></header><div className="yr-nums">{l.map(x => <div key={x.small}><small>{x.small}</small><b>{x.big}</b></div>)}<div><small>Longest streak</small><b>{plural(y.streak, 'day')}</b></div></div><Bars y={y} /><footer>Made with Conjunct</footer></div>
      : <div className={`yr-page is-${at % 5}`} key={at} aria-live="polite"><small>{l[at].small}</small><h2>{l[at].big}</h2><p>{l[at].text}</p>{l[at].small === 'Your busiest month' && <Bars y={y} />}<div className="yr-dots" aria-hidden>{[...l, 0].map((_, i) => <i key={i} className={i === at ? 'is-on' : ''} />)}</div></div>}
  </Dialog>
}

export function Badges({ u }: { u: UsageStats }) {
  const l = badges(u).sort((a, b) => Number(won(b)) - Number(won(a)) || b.have / b.need - a.have / a.need), [all, setAll] = useState(false), n = l.filter(won).length
  return <section data-set="Achievements"><div className="pf-sec"><h3>Achievements</h3><span className="yr-count">{n} of {l.length}</span></div>
    <ul className="yr-badges">{(all ? l : l.slice(0, 6)).map(b => <li key={b.id} className={won(b) ? 'is-won' : ''}><i aria-hidden>{won(b) ? <Award size={19} /> : <Lock size={15} />}</i><span><b>{b.name}</b><small>{b.text}</small>{!won(b) && <u role="progressbar" aria-label={b.name} aria-valuenow={Math.round(b.have / b.need * 100)} aria-valuemin={0} aria-valuemax={100}><s style={{ width: `${b.have / b.need * 100}%` }} /></u>}</span></li>)}</ul>
    {l.length > 6 && <Button size="s" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all ${l.length}`}</Button>}</section>
}
