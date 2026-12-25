import './share.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { save as saveAs } from '@tauri-apps/plugin-dialog'
import { Copy, Download, TriangleAlert } from 'lucide-react'
import { create } from 'zustand'
import { Markdown } from '../chat/Markdown'
import { textOf } from '../chat/logic/parts'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Session } from '../lib/types'
import { AppIcon } from '../ui/Mark'
import { Avatar, Button, Dialog, LogoTile, Segmented, Switch } from '../ui'
import { chosen, type Part, risks } from './logic'
import { shoot } from './shot'

const useShare = create<{ chat: Session | null }>(() => ({ chat: null })), st = () => useStore.getState()
export async function shareChat(id: string) { const open = st().session, chat = open?.id === id ? open : await st().guard(() => api.sessionGet(id)); if (!chat) return; if (!chosen(chat.messages, 'all').length) return st().toast('There is nothing to share in this chat yet.'); useShare.setState({ chat }) }

export function ShareChat() {
  const chat = useShare(s => s.chat), close = () => useShare.setState({ chat: null }), [kept, setKept] = useState<Session | null>(null), [part, setPart] = useState<Part>('last'), [me, setMe] = useState(true), [title, setTitle] = useState(true), [busy, setBusy] = useState(''), card = useRef<HTMLDivElement>(null)
  const name = useStore(s => s.settings?.profile.name)
  useEffect(() => { if (chat) { setKept(chat); setPart('last') } }, [chat])
  const list = useMemo(() => (kept ? chosen(kept.messages, part) : []), [kept, part]), watch = useMemo(() => risks(list), [list])
  const make = () => shoot(card.current!)
  const copy = async () => { setBusy('copy'); await st().guard(async () => { await navigator.clipboard.write([new ClipboardItem({ 'image/png': make() })]); st().toast('Picture copied. Paste it anywhere.', 'ok') }); setBusy('') }
  const save = async () => { setBusy('save'); await st().guard(async () => {
    const b = await make(), file = `${(kept!.title || 'Chat').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().slice(0, 60) || 'Chat'}.png`, path = isTauri() ? await saveAs({ title: 'Save picture', defaultPath: file, filters: [{ name: 'PNG picture', extensions: ['png'] }] }) : file
    if (!path) return; await api.profileCardSave(path, [...new Uint8Array(await b.arrayBuffer())]); st().toast('Picture saved.', 'ok') }); setBusy('') }
  return (
    <Dialog open={!!chat} onClose={close} title="Share this chat" width={860} footer={<><Button icon={<Copy size={15} />} loading={busy === 'copy'} disabled={!!busy} onClick={() => void copy()}>Copy picture</Button><Button variant="primary" icon={<Download size={15} />} loading={busy === 'save'} disabled={!!busy} onClick={() => void save()}>Save picture</Button></>}>
      <div className="sc-bar"><Segmented label="What to share" value={part} onChange={setPart} options={[{ value: 'last', label: 'Last answer' }, { value: 'all', label: 'Whole chat' }]} /><label>Title<Switch label="Show the title" checked={title} onChange={setTitle} /></label><label>My name<Switch label="Show my name and picture" checked={me} onChange={setMe} /></label></div>
      {watch.length > 0 && <p className="sc-risk" role="alert"><TriangleAlert size={15} />Look before you share: this has {watch.join(', ')} in it.</p>}
      <div className="sc-view"><div className="sc-card" ref={card}>
        {title && kept?.title && <h2>{kept.title}</h2>}
        {list.map(m => m.role === 'user' ? <div key={m.id} className="sc-me">{me && <Avatar size={26} />}<div><b>{me && name && name !== 'You' ? name : 'Question'}</b><p>{textOf(m)}</p></div></div>
          : <div key={m.id} className="sc-ai">{m.brand && <LogoTile brand={m.brand} size={26} />}<div><b>{m.modelName ?? 'AI'}</b><Markdown text={textOf(m)} /></div></div>)}
        <footer><AppIcon size={20} />Made with Conjunct</footer>
      </div></div>
    </Dialog>
  )
}
