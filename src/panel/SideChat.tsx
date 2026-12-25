import '../chat/chat.css'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'
import { ArrowUp, ChevronDown, MessagesSquare, Square, SquareArrowOutUpRight, SquarePen } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Attachment, Message } from '../lib/types'
import { cx, IconButton, Logo, Popover, Switch } from '../ui'
import { Waiting } from '../chat/MessageView'
import { Ask, Row } from '../chat/PlainRows'
import { ModelList } from '../chat/ModelPicker'
import * as T from '../code/tabs'
import { quoteMain } from './quote'

const KEY = 'vc.side'
interface Ui { text: string; include: boolean; id: string | null; pending: Message | null; seen: Record<string, { main: string; after: string | null }> }   // seen: how much of which conversation a side chat was already given
const old = ((): Partial<Ui> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {} } catch { return {} } })()
const useUi = create<Ui>(() => ({ text: old.text ?? '', include: old.include !== false, id: old.id ?? null, pending: null, seen: old.seen ?? {} }))
let timer: ReturnType<typeof setTimeout> | undefined
useUi.subscribe(({ text, include, id, seen }) => { clearTimeout(timer); timer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify({ text, include, id, seen: id && seen[id] ? { [id]: seen[id] } : {} })) } catch { /* only convenience data */ } }, 300) })
useStore.subscribe((s, p) => { if (s.side?.id !== p.side?.id) useUi.setState({ id: s.side?.id ?? null }) })
const st = () => useStore.getState()
const base64 = (s: string) => { let b = ''; for (const c of new TextEncoder().encode(s)) b += String.fromCharCode(c); return btoa(b) }

async function send() {
  const { text, include, seen } = useUi.getState(), t = text.trim(), { side, session: main, busy } = st()
  if (!t || useUi.getState().pending || (side && busy[side.id])) return
  const known = side ? seen[side.id] : undefined, after = main && known?.main === main.id ? known.after : null, q = include && main ? quoteMain(main, after) : null
  useUi.setState({ text: '', pending: { id: 'pending', role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: t }] } })
  let files: Attachment[] | undefined = []
  if (q) files = await st().guard(async () => [await api.attachmentPaste('Main conversation.md', base64(q.text))])
  const ok = !!files && (await st().sendSide(t, files)), now = st().side
  useUi.setState(u => ({ pending: null, ...(ok ? {} : { text: u.text || t }), ...(ok && q && now && main ? { seen: { [now.id]: { main: main.id, after: q.last } } } : {}) }))
}
/** Leaves the panel for the normal chat screen, reply and all. */
async function openFull() {
  const id = st().side?.id; if (!id) return
  await st().openSession(id); if (st().session?.id !== id) return
  useStore.setState(s => { const a = T.dropTab(s.openFiles, s.activeFile, T.SIDE), b = T.dropTab(s.chatTabs, s.chatTab, T.SIDE); return { openFiles: a.tabs, activeFile: a.active, chatTabs: b.tabs, chatTab: b.active, panelOpen: { code: s.panelOpen.code && a.tabs.length > 0, chat: s.panelOpen.chat && b.tabs.length > 0 } } })
}

export default function SideChat() {
  const side = useStore(s => s.side), main = useStore(s => s.session), busy = useStore(s => !!(s.side && s.busy[s.side.id])), perms = useStore(s => s.permissions), { text, include, pending } = useUi()
  const model = useStore(s => s.models.find(m => m.key === s.sideModel) ?? s.models.find(m => m.key === s.modelKey))
  const box = useRef<HTMLDivElement>(null), area = useRef<HTMLTextAreaElement>(null), stuck = useRef(true)
  const messages = pending ? [...side?.messages ?? [], pending] : side?.messages ?? [], mine = perms.filter(p => p.sessionId === side?.id), ready = !!text.trim() && !pending
  // The side chat of the last run comes back with its tab.
  useEffect(() => { const { id } = useUi.getState(); if (id && !st().side) void st().openSide(id).then(ok => { if (!ok && useUi.getState().id === id) useUi.setState({ id: null }) }) }, [])
  useEffect(() => { area.current?.focus({ preventScroll: true }) }, [side?.id])
  useLayoutEffect(() => { const el = box.current; if (el && stuck.current) el.scrollTop = el.scrollHeight })
  useLayoutEffect(() => { const el = area.current; if (!el) return; el.style.height = '0'; el.style.height = `${Math.min(el.scrollHeight, 180)}px` }, [text])
  const submit = () => { stuck.current = true; void send() }
  return (
    <section className="pn-sidechat" aria-label="Side chat">
      <div className="pn-sidehead">
        <Popover className="ch-models-pop" label="AI for the side chat" trigger={<button type="button" className="ch-pick" aria-label={model ? `AI for the side chat: ${model.name}. Change` : 'Choose an AI for the side chat'}>{model && <Logo brand={model.brand} size={15} />}<span className="ch-pick-name">{model?.name ?? 'Choose an AI'}</span><ChevronDown size={13} aria-hidden /></button>}>
          {close => <ModelList value={model?.key ?? null} onPick={m => { useStore.setState({ sideModel: m.key }); close(); area.current?.focus() }} />}
        </Popover>
        <span className="pn-gap" />
        <IconButton label="New side chat" size="s" disabled={!side} onClick={() => { st().newSide(); area.current?.focus() }}><SquarePen size={15} /></IconButton>
        <IconButton label="Open as a full chat" size="s" disabled={!side} onClick={() => void openFull()}><SquareArrowOutUpRight size={15} /></IconButton>
      </div>
      <div className="pn-talk" ref={box} tabIndex={-1} onScroll={e => { const el = e.currentTarget; stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
        {messages.length ? <div className="pn-msgs" role="log" aria-label="Side chat messages">{messages.map(m => <Row key={m.id} m={m} />)}{pending && <Waiting since={pending.createdAt} brand={model?.brand} />}{mine.map(p => <Ask key={p.requestId} p={p} />)}</div>
          : <div className="pn-blank"><MessagesSquare size={20} aria-hidden /><h3>Ask on the side</h3><p>A separate chat next to the main one. Nothing you ask here changes the main conversation.</p></div>}
      </div>
      <div className="pn-write">
        <div className="ch-box">
          <textarea ref={area} rows={1} value={text} aria-label="Side chat message" placeholder="Ask on the side" onChange={e => useUi.setState({ text: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
          <div className="ch-bar">
            {main ? <label className="pn-include"><Switch checked={include} onChange={v => useUi.setState({ include: v })} label="Include the main conversation" /><span>Include the main conversation</span></label> : <span className="ch-dim">No main conversation is open</span>}
            <span className="pn-gap" />
            <button type="button" className={cx('ch-send', busy && 'is-stop')} aria-label={busy ? 'Stop the side reply' : 'Send to the side chat'} disabled={!busy && !ready} onClick={() => (busy ? void st().guard(() => api.turnCancel(side!.id)) : submit())}>{busy ? <Square size={12} fill="currentColor" /> : <ArrowUp size={17} strokeWidth={2.3} />}</button>
          </div>
        </div>
      </div>
      <p className="sr-only" role="status">{busy ? 'The side chat is answering' : ''}{mine.length ? 'The side chat needs your permission' : ''}</p>
    </section>
  )
}
