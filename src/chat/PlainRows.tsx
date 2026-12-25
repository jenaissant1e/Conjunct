// Messages without the main chat's tools: used by the side chat and the second AI's column.
import { useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Message, PermissionRequest } from '../lib/types'
import { Button, LogoTile } from '../ui'
import { copyText } from './local'
import { textOf } from './logic/parts'
import { AssistantBody, AttachmentView, ErrorNote, Facts, Waiting } from './MessageView'

const st = () => useStore.getState()
export function Ask({ p }: { p: PermissionRequest }) {
  const [sent, setSent] = useState(false), yes = p.options.find(o => o.kind === 'allow_once'), no = p.options.find(o => o.kind.startsWith('reject'))
  const reply = (id: string) => { setSent(true); void st().replyPermission(p, id) }
  return <section className="ch-perm" aria-label={`Allow this? ${p.tool.title}`}><header><h3>Allow this?</h3></header><p className="ch-perm-what">{p.tool.title || p.tool.paths[0]}</p>{p.tool.input && <pre className="ch-perm-cmd selectable" tabIndex={0}>{p.tool.input}</pre>}
    <footer>{yes && <Button size="s" variant="primary" disabled={sent} onClick={() => reply(yes.id)}>Allow once</Button>}<Button size="s" variant="ghost" disabled={sent} onClick={() => (no ? reply(no.id) : (setSent(true), void st().guard(() => api.turnCancel(p.sessionId))))}>Deny</Button></footer></section>
}
export function Row({ m, onRetry }: { m: Message; onRetry?: () => void }) {
  const live = m.status === 'streaming'
  if (m.role === 'user') return <article className="ch-msg is-user" aria-label="You"><div className="ch-user-wrap">{!!m.attachments?.length && <div className="ch-atts">{m.attachments.map(a => <AttachmentView key={a.path} a={a} />)}</div>}<div className="ch-user selectable">{textOf(m)}</div></div></article>
  return (
    <article className="ch-msg is-assistant" aria-label={m.modelName ?? 'AI'}>
      <header className="ch-who">{m.brand && <LogoTile brand={m.brand} size={22} />}<span>{m.modelName ?? 'AI'}</span></header>
      <div className="ch-body"><AssistantBody m={m} live={live} />
        {live && !m.parts.length && <Waiting since={m.createdAt} brand={m.brand} modelKey={m.modelKey} />}
        {m.status === 'cancelled' && <p className="ch-dim">You stopped this reply.</p>}
        {(m.status === 'error' || m.error) && (onRetry ? <ErrorNote text={m.error || 'The AI stopped without saying why.'} onRetry={onRetry} /> : <div className="ch-error" role="alert"><p className="selectable">{m.error || 'The AI stopped without saying why.'}</p></div>)}
        {!live && <div className="ch-acts"><button type="button" className="ch-link ch-dim" onClick={() => void copyText(textOf(m))}>Copy</button>{onRetry && <button type="button" className="ch-link ch-dim" onClick={onRetry}>Try again</button>}<Facts m={m} /></div>}
      </div>
    </article>
  )
}
