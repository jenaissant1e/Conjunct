import './welcome.css'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CodeXml, ImagePlus, MessagesSquare, Monitor } from 'lucide-react'
import { create } from 'zustand'
import { GetStarted } from '../chat/GetStarted'
import { useStore } from '../lib/store'
import { AppIcon } from '../ui/Mark'
import { Avatar, Button, TextField } from '../ui'
import { CropDialog } from './ProfilePicture'
import { change, setAppearance } from './settings/common'
import { THEMES } from './settings/Appearance'
import { appearanceOf } from './theme'

const DONE = 'welcome.done'
export const useWelcome = create<{ open: boolean }>(() => ({ open: false }))
export const openWelcome = () => useWelcome.setState({ open: true })
/** Only for someone new: nothing said, no name, no chats, and never shown before. */
export function welcomeNew() {
  const s = useStore.getState()
  try { if (localStorage.getItem(DONE) || s.sessions.length || (s.settings?.profile.name ?? 'You') !== 'You') return } catch { return }
  openWelcome()
}
const finish = () => { try { localStorage.setItem(DONE, '1') } catch { /* asked again next time */ } useWelcome.setState({ open: false }) }
const TITLES = ['Welcome to Conjunct', 'Pick a look', 'How much should move?', 'Connect your first AI', 'What will you do most?']

export function Welcome() {
  const open = useWelcome(s => s.open), ready = useStore(s => s.ready), s = useStore(x => x.settings), connected = useStore(x => x.providers.some(p => p.enabled && p.state === 'connected'))
  const [at, setAt] = useState(0), [name, setName] = useState(''), [file, setFile] = useState<File | null>(null), pick = useRef<HTMLInputElement>(null), head = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (ready) welcomeNew() }, [ready])
  useEffect(() => { if (open) { setAt(0); const n = useStore.getState().settings?.profile.name; setName(n && n !== 'You' ? n : '') } }, [open])
  useEffect(() => { if (open) head.current?.focus({ preventScroll: true }) }, [open, at])
  if (!open || !s) return null
  const a = appearanceOf(s), last = at === TITLES.length - 1
  const saveName = () => { const n = name.trim(); if (at === 0 && n && n !== s.profile.name) void change({ profile: { ...s.profile, name: n } }) }
  const next = () => { saveName(); last ? finish() : setAt(at + 1) }
  const start = (space: 'chat' | 'code') => { finish(); useStore.getState().newSession(space) }
  return (
    <div className="wl" role="dialog" aria-modal="true" aria-labelledby="wl-title" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); finish() } }}>
      <div className="wl-in">
        <div className="wl-steps" role="img" aria-label={`Step ${at + 1} of ${TITLES.length}`}>{TITLES.map((_, i) => <i key={i} className={i <= at ? 'is-on' : ''} />)}</div>
        {at === 0 && <AppIcon size={68} />}
        <h1 id="wl-title" ref={head} tabIndex={-1}>{TITLES[at]}</h1>
        <section key={at} className="wl-page">
          {at === 0 && <><p>All your AIs in one place. A few quick questions, and everything can be changed later.</p>
            <form className="wl-you" onSubmit={e => { e.preventDefault(); next() }}><button type="button" className="sh-profile-pic" aria-label="Choose a profile picture" onClick={() => pick.current?.click()}><Avatar size={64} as={{ name: name || 'You', avatar: s.profile.avatar }} /><span aria-hidden><ImagePlus size={18} /></span></button><TextField label="What should we call you?" placeholder="Your name" maxLength={60} value={name} onChange={e => setName(e.target.value)} /></form></>}
          {at === 1 && <div className="wl-cards" role="radiogroup" aria-label="Look">{THEMES.map(t => <button key={t.id} type="button" role="radio" aria-checked={!a.followSystem && s.theme === t.id} onClick={() => void change({ theme: t.id, appearance: { ...a, followSystem: false } })}><span className="sh-theme-pic" data-theme={t.id} aria-hidden><i className="a"><b /><b /><b /></i><i className="b"><b className="u" /><b /><b /><b className="s" /><em /></i></span><b>{t.name}</b><small>{t.note}</small></button>)}
            <button type="button" role="radio" aria-checked={a.followSystem} className="wl-row" onClick={() => void setAppearance({ followSystem: true })}><Monitor size={18} /><span><b>Follow Windows</b><small>Light or dark, whatever Windows uses</small></span></button></div>}
          {at === 2 && <div className="wl-cards is-two" role="radiogroup" aria-label="Animations">
            <button type="button" role="radio" aria-checked={s.motion === 'full'} onClick={() => void change({ motion: 'full' })}><span className="wl-demo is-full" aria-hidden><i /><i /><i /></span><b>Full</b><small>Soft fades and small movements</small></button>
            <button type="button" role="radio" aria-checked={s.motion === 'reduced'} onClick={() => void change({ motion: 'reduced' })}><span className="wl-demo" aria-hidden><i /><i /><i /></span><b>Reduced</b><small>Things simply appear, nothing slides</small></button></div>}
          {at === 3 && (connected ? <p className="wl-ok"><Check size={18} />An AI is connected. You can add more in Settings.</p> : <GetStarted />)}
          {at === 4 && <div className="wl-cards is-two"><button type="button" onClick={() => start('chat')}><MessagesSquare size={26} /><b>Chat</b><small>Ask, write, plan and learn</small></button><button type="button" onClick={() => start('code')}><CodeXml size={26} /><b>Code</b><small>Build and change projects on this PC</small></button></div>}
        </section>
        <footer>{at > 0 ? <Button variant="ghost" icon={<ArrowLeft size={15} />} onClick={() => setAt(at - 1)}>Back</Button> : <Button variant="ghost" onClick={finish}>Skip setup</Button>}<span />{!last && <Button variant="primary" onClick={next}>{at === 3 && !connected ? 'Later' : 'Next'}<ArrowRight size={15} /></Button>}</footer>
      </div>
      <input ref={pick} type="file" accept="image/*" hidden onChange={e => { setFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
      <CropDialog file={file} onClose={() => setFile(null)} onDone={avatar => { setFile(null); void change({ profile: { ...s.profile, name: name.trim() || s.profile.name, avatar } }) }} />
    </div>
  )
}
