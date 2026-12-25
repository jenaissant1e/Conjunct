import { useEffect, useRef, useState } from 'react'
import { Reorder, useDragControls } from 'motion/react'
import { ArrowUp, GripVertical, ListEnd, Paperclip, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
import type { QueuedMessage } from '../lib/ipc'
import { Button, cx, IconButton } from '../ui'
import { clearQueue, editQueued, flushQueue, loadQueue, removeQueued, reorderQueue, retryQueued, sendNow, useQueued } from './queue'
import { queuePreview } from './logic/queue'

const STATUS: Record<QueuedMessage['status'], string> = { queued: 'Queued', sending: 'Sending', sent: 'Sent', failed: 'Failed' }
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

function Row({ sid, m, move, drop }: { sid: string; m: QueuedMessage; move: (by: number) => void; drop: () => void }) {
  const drag = useDragControls(), [text, setText] = useState<string | null>(null), field = useRef<HTMLTextAreaElement>(null), waits = m.status === 'queued' || m.status === 'failed'
  useEffect(() => { if (text !== null) field.current?.focus() }, [text === null])
  // It went out while being edited: what is sent can't be changed any more.
  useEffect(() => { if (!waits) setText(null) }, [waits])
  const save = async () => { if (text === null) return; if (text.trim() === m.text.trim() || (await editQueued(sid, m.id, text))) setText(null) }
  return (
    <Reorder.Item as="li" value={m.id} dragListener={false} dragControls={drag} onDragEnd={drop} className={cx('ch-q-row', `is-${m.status}`)}>
      <button type="button" className="ch-q-grip" aria-label="Move this message. Use the arrow keys" title="Drag to change the order" disabled={!waits} onPointerDown={e => waits && drag.start(e)}
        onKeyDown={e => { if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return; e.preventDefault(); move(e.key === 'ArrowUp' ? -1 : 1) }}><GripVertical size={13} aria-hidden /></button>
      <div className="ch-q-main">
        {text === null ? <span className="ch-q-text" title={m.text}>{queuePreview(m)}</span> : (
          <textarea ref={field} rows={Math.min(6, text.split('\n').length)} value={text} aria-label="Edit the queued message" onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setText(null) } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save() } }} />
        )}
        {m.error && <span className="ch-q-error" role="status">{m.error}</span>}
      </div>
      {m.attachments.length > 0 && <span className="ch-q-files" title={m.attachments.map(a => a.name).join('\n')}><Paperclip size={12} aria-hidden />{m.attachments.length}</span>}
      <time className="ch-q-time" dateTime={m.created_at}>{time(m.created_at)}</time>
      <span className="ch-q-status">{STATUS[m.status]}</span>
      <span className="ch-q-acts">
        {text !== null ? <><Button size="s" onClick={() => void save()}>Save</Button><IconButton size="s" label="Cancel editing" onClick={() => setText(null)}><X size={13} /></IconButton></> : waits && <>
          {m.status === 'failed' && <Button size="s" icon={<RotateCcw size={12} />} onClick={() => void retryQueued(sid, m.id)}>Retry</Button>}
          <Button size="s" variant="ghost" icon={<ArrowUp size={12} />} title="Stops the current reply and sends this next" onClick={() => void sendNow(sid, m.id)}>Send now</Button>
          <IconButton size="s" label="Edit" onClick={() => setText(m.text)}><Pencil size={13} /></IconButton>
          <IconButton size="s" label="Delete from the queue" onClick={() => void removeQueued(sid, m.id)}><Trash2 size={13} /></IconButton>
        </>}
      </span>
    </Reorder.Item>
  )
}

/** The messages waiting in this chat, right above the message box. */
export function QueueStrip({ sid }: { sid: string }) {
  const l = useQueued(sid), [order, setOrder] = useState<string[] | null>(null)
  useEffect(() => { void loadQueue(sid) }, [sid])
  useEffect(() => setOrder(null), [l])
  if (!l.length) return null
  const by = new Map(l.map(m => [m.id, m])), ids = (order ?? l.map(m => m.id)).filter(id => by.has(id)), waiting = l.filter(m => m.status === 'queued' || m.status === 'failed').length
  const save = (next: string[]) => { if (next.join() !== l.map(m => m.id).join()) void reorderQueue(sid, next) }
  const move = (id: string, by: number) => { const i = ids.indexOf(id), j = i + by; if (j < 0 || j >= ids.length) return; const n = [...ids]; n.splice(i, 1); n.splice(j, 0, id); save(n) }
  return (
    <section className="ch-queue" aria-label="Queued messages">
      <header><ListEnd size={13} aria-hidden /><span>{waiting ? `${waiting} waiting` : 'Sending'}</span><span className="ch-grow" />
        <Button size="s" variant="ghost" disabled={!waiting} title="Sends all of them in this order" onClick={() => void flushQueue(sid)}>Flush queue</Button>
        <Button size="s" variant="ghost" disabled={!waiting} onClick={() => void clearQueue(sid)}>Clear queue</Button>
      </header>
      <Reorder.Group as="ol" axis="y" values={ids} onReorder={setOrder}>
        {ids.map(id => { const m = by.get(id); return m && <Row key={id} sid={sid} m={m} move={d => move(id, d)} drop={() => order && save(order)} /> })}
      </Reorder.Group>
    </section>
  )
}
