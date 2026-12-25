import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AppWindow, BookOpen, ChevronRight, Code2, Copy, FileText, GitBranch, Image, MoreHorizontal, Pencil, RotateCcw, Scale, Shapes, Undo2, Workflow } from 'lucide-react'
import { BRAND } from '../lib/brand'
import { THOUGHTS } from '../lib/limits'
import { Lru } from '../lib/lru'
import { useStore } from '../lib/store'
import type { Artifact, Attachment, Brand, Checkpoint, Message } from '../lib/types'
import { Button, cx, IconButton, Logo, LogoTile, Menu, Spinner, type MenuItem } from '../ui'
import { revertTo } from './Revert'
import { useLayer } from '../ui/layers'
import { openNote } from '../vault/state'
import { branchFrom, copyText, openArtifact, resendEdited, retryMessage, secondOpinion, thumbOf, useLocal, useNow } from './local'
import { fixFor } from './logic/errors'
import { duration, fileSize, segments, textOf } from './logic/parts'
import { wordAt } from './logic/thinking'
import { ChangesCard } from './ChangesCard'
import { effortLabel } from './logic/models'
import { Markdown } from './Markdown'
import { Native, NativeLive, useFlavor } from './Native'
import { money, nextAi } from './logic/limits'
import { ModelDialog } from './ModelPicker'
import { SecondOpinion } from './SecondOpinion'
import { ThinkMark } from './ThinkMark'
import { ToolGroup } from './Tools'
import { useWork } from './work'

export const KIND: Record<Artifact['kind'], { label: string; Icon: typeof Code2 }> = { html: { label: 'Page', Icon: AppWindow }, svg: { label: 'Drawing', Icon: Shapes }, mermaid: { label: 'Diagram', Icon: Workflow }, markdown: { label: 'Document', Icon: FileText }, code: { label: 'Code', Icon: Code2 } }

export function AttachmentView({ a, onRemove }: { a: Attachment; onRemove?: () => void }) {
  const src = a.kind === 'image' ? thumbOf(a) : '', [bad, setBad] = useState(false)
  return (
    <div className={cx('ch-att', src && !bad && 'is-pic')} title={`${a.name}, ${fileSize(a.size)}`}>
      {src && !bad ? <img src={src} alt={a.name} onError={() => setBad(true)} /> : <><span className="ch-att-ico" aria-hidden>{a.kind === 'image' ? <Image size={15} /> : <FileText size={15} />}</span><span className="ch-att-name">{a.name}</span><span className="ch-dim">{fileSize(a.size)}</span></>}
      {onRemove && <button type="button" className="ch-att-x" aria-label={`Remove ${a.name}`} onClick={onRemove}>×</button>}
    </div>
  )
}

/** How long each thought took, for this run of the app only: the engines do not report it. */
const thought = new Lru<string, { from: number; to?: number }>('thought times', THOUGHTS)
/** The AI's own mark and words, counted from the start of the reply so that the word stays when thoughts begin. Screen readers only hear "Thinking". */
export function Ponder({ brand, since, now }: { brand?: Brand; since: number; now: number }) {
  const word = wordAt(brand, String(since), now - since)
  return <span className="tk-line" style={brand && ({ '--tk': BRAND[brand]?.accent } as CSSProperties)}>{brand ? <ThinkMark brand={brand} /> : <Spinner size={13} />}<span className="sr-only">Thinking</span><span key={word} className="tk-word" aria-hidden><span>{word}</span></span></span>
}
function Thinking({ id, text, live, brand, since }: { id: string; text: string; live: boolean; brand?: Brand; since: number }) {
  const full = useWork(s => s.show === 'full'), [mine, setOpen] = useState<boolean | null>(null), open = mine ?? full, now = useNow(live)
  if (live && !thought.has(id)) thought.set(id, { from: Date.now() })
  const t = thought.get(id); if (t && !live && !t.to) t.to = Date.now()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (live && open && box.current) box.current.scrollTop = box.current.scrollHeight }, [text, live, open])
  const took = t ? duration(Math.max(0, (live ? now : t.to ?? now) - t.from)) : ''
  return (
    <div className={cx('ch-think', full && 'is-full')}>
      <button type="button" className={cx('ch-group', open && 'is-open')} aria-expanded={open} onClick={() => setOpen(!open)}>
        {live ? <Ponder brand={brand} since={since} now={now} /> : <span>{took ? `Thought for ${took}` : 'Thinking'}</span>}{live && <span className="ch-dim ch-num">{took}</span>}<ChevronRight size={13} className="ch-chev" aria-hidden />
      </button>
      {open && <div className="ch-think-body" ref={box}><Markdown text={text} live={live} /></div>}
    </div>
  )
}

function UserMessage({ m, busy, index }: { m: Message; busy: boolean; index: number }) {
  const [edit, setEdit] = useState<string | null>(null), [all, setAll] = useState(false), text = textOf(m), pending = m.id === 'pending', long = text.length > 1800 || text.split('\n').length > 24
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { const el = area.current; if (el && edit !== null) { el.style.height = '0'; el.style.height = `${Math.min(el.scrollHeight + 2, 420)}px` } }, [edit])
  useLayer(edit !== null, () => setEdit(null), () => [area.current], false)
  const save = () => { const t = edit?.trim(); if (!t || busy) return; setEdit(null); void resendEdited(m, t) }
  if (edit !== null) return (
    <div className="ch-user is-edit">
      <textarea ref={area} autoFocus value={edit} aria-label="Edit message" onFocus={e => e.target.setSelectionRange(edit.length, edit.length)} onChange={e => setEdit(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save() } }} />
      <div className="ch-edit-foot"><span className="ch-dim">Replaces this message and everything after it.</span><Button size="s" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button size="s" variant="primary" disabled={!edit.trim() || busy} onClick={save}>Send</Button></div>
    </div>
  )
  return (
    <div className="ch-user-wrap">
      {!!m.attachments?.length && <div className="ch-atts">{m.attachments.map(a => <AttachmentView key={a.path} a={a} />)}</div>}
      {text && <div className={cx('ch-user selectable', long && !all && 'is-long')}>{text}</div>}
      {long && <button type="button" className="ch-link" onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show all'}</button>}
      {!pending && <div className="ch-acts">
        <time className="ch-dim ch-num" dateTime={new Date(m.createdAt).toISOString()}>{clock(m.createdAt)}</time>
        <IconButton size="s" label="Copy" onClick={() => copyText(text)}><Copy size={14} /></IconButton>
        <IconButton size="s" label="Edit and resend" disabled={busy} onClick={() => setEdit(text)}><Pencil size={14} /></IconButton>
        <IconButton size="s" label="Revert to before this message" disabled={busy} onClick={() => revertTo(m)}><Undo2 size={14} /></IconButton>
        {index > 0 && <IconButton size="s" label="Branch from here" disabled={busy} onClick={() => branchFrom(m.id)}><GitBranch size={14} /></IconButton>}
      </div>}
    </div>
  )
}
const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

export function ErrorNote({ text, onRetry, onRetryWith, next }: { text: string; onRetry?: () => void; onRetryWith?: () => void; /** The AI offered when this one reached its limit. */ next?: { name: string; brand: Brand; go: () => void } }) {
  const fix = fixFor(text), st = useStore.getState()
  return (
    <div className="ch-error" role="alert">
      <p className="selectable">{text}</p>
      <div>
        {fix === 'connections' && <Button size="s" variant="primary" onClick={() => st.setView('connections')}>Open Connections</Button>}
        {fix === 'usage' && next && <Button size="s" variant="primary" icon={<Logo brand={next.brand} size={13} />} onClick={next.go}>Go on with {next.name}</Button>}
        {onRetry && <Button size="s" variant={fix ? 'soft' : 'primary'} icon={<RotateCcw size={13} />} onClick={onRetry}>Try again</Button>}
        {onRetryWith && fix !== 'connections' && fix !== 'new' && <Button size="s" onClick={onRetryWith}>Use another AI</Button>}
        {fix === 'usage' && <Button size="s" variant="ghost" onClick={() => st.setView('usage')}>See limits</Button>}
        {fix === 'new' && <Button size="s" variant="primary" onClick={() => st.newSession()}>Start a new chat</Button>}
      </div>
    </div>
  )
}

export interface MessageProps { m: Message; index: number; last: boolean; busy: boolean; artifacts: Artifact[]; checkpoint?: Checkpoint; laterChanges: boolean; onUndone: () => void }
export const MessageView = memo(function MessageView(p: MessageProps) {
  return <article className={cx('ch-msg', `is-${p.m.role}`)} data-mid={p.m.id} aria-label={p.m.role === 'user' ? 'You' : p.m.modelName ?? 'AI'}>{p.m.role === 'user' ? <UserMessage {...p} /> : <Assistant {...p} />}</article>
})
const NONE: string[] = []

function Notes({ notes }: { notes: { title: string; path: string }[] }) {
  return <div className="ch-notes">{notes.map((n, j) => <button key={j} type="button" className="ch-note" onClick={() => { const st = useStore.getState(); openNote(st.space === 'code' ? st.session?.project ?? st.project?.path ?? '' : '', n.path) }}><BookOpen size={13} aria-hidden /><span>Saved to vault: {n.title}</span></button>)}</div>
}
export function AssistantBody({ m, live, artifacts }: { m: Message; live: boolean; artifacts?: Artifact[] }) {
  const flavor = useFlavor(m.modelKey), segs = useMemo(() => segments(m.parts), [m.parts])
  if (flavor) return <Native f={flavor} m={m} live={live} artifacts={artifacts} memory={s => <Notes notes={s.notes} />} />
  return <>
    {segs.map((s, i) => {
      const tail = live && i === segs.length - 1
      if (s.type === 'text') return <Markdown key={s.key} text={s.text} live={tail} artifacts={artifacts} />
      if (s.type === 'thinking') return <Thinking key={s.key} id={`${m.id}:${s.key}`} text={s.text} live={tail} brand={m.brand} since={m.createdAt} />
      if (s.type === 'tools') return <ToolGroup key={s.key} tools={s.tools} live={live} />
      return <Notes key={s.key} notes={s.notes} />
    })}
  </>
}
export function Waiting({ since, brand, modelKey }: { since: number; brand?: Brand; modelKey?: string }) {
  const now = useNow(true), flavor = useFlavor(modelKey)
  if (flavor) return <div className={`nv is-${flavor}`}><NativeLive f={flavor} since={since} /></div>
  return <div className="ch-wait" role="status"><Ponder brand={brand} since={since} now={now} />{now - since > 2500 && <span className="ch-dim ch-num">{duration(now - since)}</span>}</div>
}
/** When, how long and, with the user's own API keys, what it cost. Tokens are on the Usage page. */
export function Facts({ m }: { m: Message }) {
  return <span className="ch-dim ch-num ch-facts">{clock(m.createdAt)}{m.durationMs ? <> · {duration(m.durationMs)}</> : null}{m.cost != null ? <> · {money(m.cost)}</> : null}</span>
}

/** Another connected AI, unless the user doesn't want that. */
function offer(m: Message) {
  const s = useStore.getState(), asked = [...(s.session?.messages ?? [])].reverse().find(x => x.role === 'user')
  const n = s.settings?.limitSwitch === 'off' ? null : nextAi(s.models, s.providers, m.modelKey, { favorites: s.settings?.favorites, vision: !!asked?.attachments?.some(a => a.kind === 'image') })
  return n ? { name: n.name, brand: n.brand, go: () => void useStore.getState().goOnWith(m.id, n.key) } : undefined
}

function Assistant({ m, last, busy, artifacts, checkpoint, laterChanges, onUndone }: MessageProps) {
  const live = m.status === 'streaming', second = useLocal(s => s.second[m.id] ?? NONE), [ask, setAsk] = useState<'retry' | 'second' | null>(null)
  const effort = m.effort, text = useMemo(() => (live ? '' : textOf(m)), [m, live]), made = artifacts.filter(a => a.messageId === m.id)
  const more: MenuItem[] = [
    { label: 'Try again with another AI', icon: <RotateCcw size={14} />, disabled: busy, onSelect: () => setAsk('retry') },
    { label: 'Get a second opinion', icon: <Scale size={14} />, onSelect: () => setAsk('second') },
    { label: 'Branch from here', icon: <GitBranch size={14} />, disabled: busy, onSelect: () => branchFrom(m.id) },
  ]
  return <>
    <header className="ch-who">{m.brand && <LogoTile brand={m.brand} />}<span>{m.modelName ?? 'AI'}</span>{effort && !/^(none|off|default)$/i.test(effort) && <span className="ch-dim">{effortLabel(effort)}</span>}</header>
    <div className="ch-body">
      <AssistantBody m={m} live={live} artifacts={artifacts} />
      {live && !m.parts.length && <Waiting since={m.createdAt} brand={m.brand} modelKey={m.modelKey} />}
      {made.length > 0 && !live && <div className="ch-made">{made.map(a => { const K = KIND[a.kind]; return <button key={a.id} type="button" className="ch-madecard" onClick={() => openArtifact(a.id)}><K.Icon size={18} aria-hidden /><span><b>{a.title}</b><small>{K.label}{a.version > 1 ? `, version ${a.version}` : ''}</small></span></button> })}</div>}
      {checkpoint && !busy && <ChangesCard key={checkpoint.id} cp={checkpoint} later={laterChanges} onDone={onUndone} />}
      {m.status === 'cancelled' && <p className="ch-dim ch-stopped">You stopped this reply.</p>}
      {(m.status === 'error' || m.error) && <ErrorNote text={m.error || 'The AI stopped without saying why.'} onRetry={busy ? undefined : () => retryMessage(m)} onRetryWith={busy ? undefined : () => setAsk('retry')} next={busy || !last ? undefined : offer(m)} />}
      {second.map(id => <SecondOpinion key={id} answerId={m.id} sessionId={id} />)}
      {!live && <div className={cx('ch-acts', last && 'is-shown')}>
        {text && <IconButton size="s" label="Copy" onClick={() => copyText(text)}><Copy size={14} /></IconButton>}
        <IconButton size="s" label="Try again" disabled={busy} onClick={() => retryMessage(m)}><RotateCcw size={14} /></IconButton>
        <Menu label="More" items={more} trigger={<IconButton size="s" label="More"><MoreHorizontal size={15} /></IconButton>} />
        <Facts m={m} />
      </div>}
    </div>
    <ModelDialog open={ask !== null} onClose={() => setAsk(null)} exclude={ask === 'second' && m.modelKey ? [m.modelKey] : undefined} title={ask === 'second' ? 'Get a second opinion from' : 'Try again with'}
      body={ask === 'second' ? 'It answers the same question without seeing this answer.' : 'Replaces this answer. The chat continues with the AI you choose.'}
      onPick={x => { if (ask === 'second') void secondOpinion(m, x.key); else void retryMessage(m, x.key) }} />
  </>
}
