import './friends.css'
import { useEffect, useState } from 'react'
import { Check, Ellipsis, UserPlus, Users, X } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Friend } from '../lib/types'
import { cleanHandle } from '../tools/profile'
import { Avatar, Button, confirm, Dialog, IconButton, Menu, Select, Switch, TextField } from '../ui'
import { activity, howLong, line, MOODS, order, type Share } from './logic'
import { act, leave, openFriends, setShare, tell, useFriends } from './state'

const Face = ({ f, size }: { f: Friend; size: number }) => <span className="fr-face"><Avatar size={size} as={{ name: f.name || f.handle, avatar: f.avatar }} />{f.state === 'friend' && <i className={`fr-dot is-${f.online ? f.mood ?? 'online' : 'off'}`} aria-hidden />}</span>
/** A small copy of the profile picture: the service takes little ones only. */
async function small(url: string | null): Promise<string | null> {
  if (!url) return null
  const i = new Image(); i.src = url; await i.decode(); const c = document.createElement('canvas'); c.width = c.height = 96; c.getContext('2d')!.drawImage(i, 0, 0, 96, 96); return c.toDataURL('image/jpeg', .82)
}

/** The sidebar part: who is there, at a glance. */
export function FriendsList() {
  const c = useFriends(s => s.circle), list = order(c?.list ?? []).filter(f => f.state === 'asks' || (f.state === 'friend' && f.online))
  if (!c?.me) return <button type="button" className="fr-row is-add" onClick={() => openFriends()}><UserPlus size={15} /><span><b>Add friends</b></span></button>
  return <div className="fr-list">{list.slice(0, 5).map(f => <button key={f.id} type="button" className="fr-row" title={f.state === 'friend' ? [f.note, activity(f)].filter(Boolean).join('. ') || line(f) : line(f)} onClick={() => openFriends()}><Face f={f} size={24} /><span><b>{f.name || f.handle}</b><small>{line(f)}</small></span></button>)}
    {!list.length && <button type="button" className="fr-row is-add" onClick={() => openFriends()}><Users size={15} /><span><b>{c.list.length ? 'Nobody is online' : 'Add friends'}</b></span></button>}</div>
}

function Join() {
  const p = useStore(s => s.settings?.profile), [handle, setHandle] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { setHandle(p?.handle ?? '') }, [p?.handle])
  const go = async () => { setBusy(true); const pic = await small(p?.avatar ?? null).catch(() => null); if (await act(() => api.friendsJoin(handle, p?.name && p.name !== 'You' ? p.name : handle, pic))) void tell(true); setBusy(false) }
  return <form className="fr-join" onSubmit={e => { e.preventDefault(); void go() }}>
    <Users size={30} /><h3>See what your friends are working on</h3><p>Pick a username that friends can add. No email and no password.</p>
    <TextField label="Username" value={handle} placeholder="yourname" spellCheck={false} maxLength={24} onChange={e => setHandle(cleanHandle(e.target.value))} />
    <Button type="submit" variant="primary" loading={busy} disabled={handle.length < 3}>Join</Button>
    <p className="sh-muted">Your username, name and picture are stored online. Your chats never are. What you work on stays hidden until you share it.</p>
  </form>
}

export function FriendsWindow() {
  const { open, circle: c, error, share } = useFriends(), [who, setWho] = useState(''), [busy, setBusy] = useState(''), [note, setNote] = useState(share.note)
  useEffect(() => { if (open) setNote(useFriends.getState().share.note) }, [open])
  const run = async (id: string, f: Parameters<typeof act>[0]) => { setBusy(id); const ok = await act(f); setBusy(''); return ok }
  const set = (p: Partial<Share>) => { setShare(p); void tell(true) }
  const remove = async (f: Friend, block: boolean) => { if (await confirm({ title: block ? `Block ${f.name || f.handle}?` : `Remove ${f.name || f.handle}?`, body: block ? 'You both disappear from each other\'s list, and they can\'t find or add you again.' : 'You both disappear from each other\'s list. You can add each other again later.', action: block ? 'Block' : 'Remove' })) void run(f.id, () => api.friendsRemove(f.id, block)) }
  const list = order(c?.list ?? [])
  return (
    <Dialog open={open} onClose={() => openFriends(false)} title="Friends" width={520}>
      {error && <p className="fr-err" role="alert">{error}</p>}
      {!c?.me ? <Join /> : <>
        <div className="fr-me"><span className="fr-face"><Avatar size={42} /><i className={`fr-dot is-${share.mood === 'hidden' ? 'off' : share.mood}`} aria-hidden /></span><span><b>{c.me.name || c.me.handle}</b><small className="selectable">@{c.me.handle}</small></span>
          <Select label="Your status" value={share.mood} onChange={mood => set({ mood: mood as Share['mood'] })} options={Object.entries(MOODS).map(([value, label]) => ({ value, label }))} /></div>
        <form className="fr-note" onSubmit={e => { e.preventDefault(); set({ note }) }}><TextField aria-label="Status text" placeholder="What are you up to?" maxLength={80} value={note} onChange={e => setNote(e.target.value)} onBlur={() => note !== share.note && set({ note })} /></form>
        <div className="fr-set"><span>Show what I'm working on<small>Chat or code, and which AI</small></span><Switch label="Show what I'm working on" checked={share.activity} onChange={activity => set({ activity })} /></div>
        {share.activity && <div className="fr-set"><span>Also show the project's name<small>Only the folder name, never files or chats</small></span><Switch label="Also show the project's name" checked={share.project} onChange={project => set({ project })} /></div>}
        <form className="fr-add" onSubmit={e => { e.preventDefault(); if (who.trim()) void run('add', () => api.friendsAsk(who)).then(ok => { if (ok) setWho('') }) }}><TextField aria-label="Add a friend by username" placeholder="Add a friend by username" value={who} spellCheck={false} onChange={e => setWho(e.target.value)} /><Button type="submit" variant="primary" loading={busy === 'add'} disabled={!who.trim()} icon={<UserPlus size={14} />}>Add</Button></form>
        <div className="fr-all">{list.map(f => <div key={f.id} className="fr-item"><Face f={f} size={36} /><span><b>{f.name || f.handle}</b><small>{line(f)}</small>{f.online && f.note && activity(f) && <small>{activity(f)}</small>}</span>
          {f.online && f.kind && <em>{howLong(f.since)}</em>}
          {f.state === 'asks' ? <><Button size="s" variant="primary" loading={busy === f.id} icon={<Check size={14} />} onClick={() => void run(f.id, () => api.friendsAccept(f.id))}>Accept</Button><IconButton size="s" label="Decline" onClick={() => void run(f.id, () => api.friendsRemove(f.id))}><X size={15} /></IconButton></>
            : f.state === 'asked' ? <Button size="s" variant="ghost" loading={busy === f.id} onClick={() => void run(f.id, () => api.friendsRemove(f.id))}>Cancel</Button>
              : <Menu label={`More about ${f.name || f.handle}`} align="end" trigger={<IconButton size="s" label="More"><Ellipsis size={15} /></IconButton>} items={[{ label: 'Remove friend', onSelect: () => void remove(f, false) }, { label: 'Block', onSelect: () => void remove(f, true) }]} />}
        </div>)}{!list.length && <p className="sh-muted">No friends yet. Ask for their username, or give them yours: <b className="selectable">@{c.me.handle}</b></p>}</div>
        <button type="button" className="sh-link fr-leave" onClick={async () => { if (await confirm({ title: 'Leave friends?', body: 'Your username, status and friends are deleted from the service. Your chats and settings stay.', action: 'Leave' })) void leave() }}>Leave friends and delete my profile</button>
      </>}
    </Dialog>
  )
}
