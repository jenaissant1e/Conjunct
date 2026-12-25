import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown } from 'lucide-react'
import { useStore } from '../lib/store'
import { FIND_MESSAGES, WINDOW_EXTRA } from '../lib/limits'
import { noteWindow } from '../lib/meter'
import type { Session } from '../lib/types'
import { FindBar } from './FindBar'
import { Compacted, Compacting } from './Compact'
import { Reverted } from './Revert'
import { loadCheckpoints, markPlan, useCheckpoints, useLocal, useSessionArtifacts } from './local'
import { textOf } from './logic/parts'
import { candidates, needsMove, offsetsOf, rangeOf, slotsOf, type Range } from './logic/window'
import { MessageView, Waiting } from './MessageView'
import { PermissionCard, PlanOffer } from './Tools'

/** Padding above the first message (.ch-col). */
const PAD = 28
export function Transcript({ session }: { session: Session }) {
  const busy = useStore(s => !!s.busy[session.id]), perms = useStore(s => s.permissions), pending = useLocal(s => s.pending[session.id]), artifacts = useSessionArtifacts(session.id)
  const checkpoints = useCheckpoints(session.id), reload = useCallback(() => void loadCheckpoints(session.id), [session.id])
  useEffect(() => { if (session.space === 'code' && !busy) reload() }, [session.space, busy, reload])
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), stuck = useRef(true), top = useRef(0), [away, setAway] = useState(false), [find, setFind] = useState(false)
  const mine = perms.filter(p => p.sessionId === session.id), l = session.messages
  const shown = useMemo(() => {
    if (!pending) return l
    const cut = l.findIndex(m => m.id === pending.replaces), kept = cut >= 0 ? l.slice(0, cut) : l
    return kept.some(m => m.role === 'user' && m.createdAt >= pending.m.createdAt) ? kept : [...kept, pending.m]
  }, [l, pending])

  /* Only what is visible is built, plus a few messages on both sides; the rest is empty space of the measured height. */
  const heights = useRef(new Map<string, number>()), [measured, setMeasured] = useState(0), [win, setWin] = useState<Range & { id: string }>({ id: '', from: 0, to: 0 }), [query, setQuery] = useState(''), wanted = useDeferredValue(find ? query : '')
  const ids = useMemo(() => shown.map(m => m.id), [shown]), offsets = useMemo(() => offsetsOf(ids, heights.current), [ids, measured]), n = ids.length
  const end0 = rangeOf(offsets, offsets[n] - (box.current?.clientHeight || 900), box.current?.clientHeight || 900, WINDOW_EXTRA), range = stuck.current || win.id !== session.id ? end0 : win
  const found = useMemo(() => candidates(shown, wanted, FIND_MESSAGES), [shown.length, wanted])
  // A message being edited or read by keyboard stays, wherever the user scrolls.
  const held = inner.current?.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>('.ch-turn-row')?.dataset.id : undefined
  const slots = slotsOf(offsets, range, held ? [...found, ids.indexOf(held)] : found)
  const latest = useRef({ offsets, range, n }); latest.current = { offsets, range, n }
  const look = useCallback(() => {
    const el = box.current; if (!el) return
    const { offsets, range, n } = latest.current, want = rangeOf(offsets, el.scrollTop - PAD, el.clientHeight, WINDOW_EXTRA)
    setWin(w => (w.id !== session.id ? { ...(needsMove(range, want, n, WINDOW_EXTRA) ? want : range), id: session.id } : needsMove(w, want, n, WINDOW_EXTRA) ? { ...want, id: session.id } : w))
  }, [session.id])
  useEffect(() => noteWindow(session.id, slots.filter(s => 'i' in s).length, n))
  useEffect(() => () => noteWindow(session.id, 0, 0), [session.id])
  useLayoutEffect(() => {
    const el = inner.current; if (!el) return
    const known = heights.current; if (known.size > ids.length + 100) { const here = new Set(ids); for (const id of known.keys()) if (!here.has(id)) known.delete(id) }
    const ro = new ResizeObserver(l => { let moved = false; for (const e of l) { const id = e.target instanceof HTMLElement ? e.target.dataset.id : undefined, h = e.borderBoxSize[0]?.blockSize; if (id && h && Math.abs((known.get(id) ?? 0) - h) > .5) { known.set(id, h); moved = true } } if (moved) setMeasured(x => x + 1) })
    for (const r of el.querySelectorAll(':scope > .ch-turn-row')) ro.observe(r)
    return () => ro.disconnect()
  }, [slots.map(s => ('i' in s ? ids[s.i] : '')).join()])
  useLayoutEffect(look, [measured, look])

  /* Stay at the bottom only while the user is there. Any move up lets go at once; coming back to the bottom holds on again. */
  const input = useRef(0), touched = () => { input.current = Date.now() }
  const free = useCallback(() => { stuck.current = false; look() }, [look])
  const jump = useCallback((smooth = false) => { const el = box.current; if (!el) return; stuck.current = true; setAway(false); el.scrollTo({ top: el.scrollHeight, behavior: smooth && el.scrollHeight - el.scrollTop - el.clientHeight < 1200 && document.documentElement.dataset.motion !== 'reduced' ? 'smooth' : 'instant' }) }, [])
  const opened = useRef('')
  useLayoutEffect(() => { if (opened.current !== session.id) { opened.current = session.id; jump() } }, [session.id])   // coming back from another screen keeps the place
  useEffect(() => {
    const el = box.current!, ro = new ResizeObserver(() => { if (stuck.current) { el.scrollTop = el.scrollHeight; top.current = el.scrollTop } else setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 120) })
    ro.observe(inner.current!); ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const onScroll = () => {
    const el = box.current!, gap = el.scrollHeight - el.scrollTop - el.clientHeight, up = el.scrollTop < top.current - 1 && Date.now() - input.current < 900   // layout changes move the scroll position too; only people let go
    if (gap < 24 && !up) stuck.current = true; else if (up && gap > 24) stuck.current = false
    top.current = el.scrollTop; setAway(!stuck.current && gap > 120)
    look()
  }
  useEffect(() => { if (pending) jump() }, [pending, jump])
  useEffect(() => {
    const open = () => setFind(true)
    const key = (e: KeyboardEvent) => { if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f' && !(e.target as HTMLElement).closest?.('.cm-editor, .xterm, [role=dialog]')) { e.preventDefault(); setFind(true); window.dispatchEvent(new Event('vc:find')) } }
    addEventListener('vc:find', open); addEventListener('keydown', key)
    return () => { removeEventListener('vc:find', open); removeEventListener('keydown', key) }
  }, [])

  // Sorted newest first, so for one message the oldest wins: the state before its turn, not a safety copy made by an undo.
  const cps = useMemo(() => {
    const by = new Map([...checkpoints].sort((a, b) => b.createdAt - a.createdAt).map(c => [c.messageId, c])), out = new Map<string, { cp: (typeof checkpoints)[number]; later: boolean }>()
    const withCp = session.messages.flatMap((m, i) => { const cp = m.role === 'assistant' ? by.get(m.id) ?? by.get(session.messages[i - 1]?.id) : undefined; return cp ? [{ id: m.id, cp }] : [] })
    withCp.forEach((x, i) => out.set(x.id, { cp: x.cp, later: i < withCp.length - 1 }))
    return out
  }, [checkpoints, session.messages])
  // Remembers which answers were written in Plan mode; the mode can change afterwards.
  const end = l[l.length - 1], plans = useLocal(s => s.plans)
  useEffect(() => { if (session.space === 'code' && session.access === 'read' && end?.status === 'streaming') markPlan(end.id) }, [end?.id, end?.status])
  const planned = session.space === 'code' && session.access === 'read' && !busy && !pending && end?.role === 'assistant' && end.status === 'done' && plans.includes(end.id) && !!textOf(end)
  const brand = useStore(s => s.models.find(m => m.key === s.modelKey)?.brand)
  const waiting = busy && shown[shown.length - 1]?.role !== 'assistant'
  return (
    <div className="ch-transcript">
      {find && <FindBar root={inner} version={`${l.length}:${found.length}:${wanted}`} onQuery={setQuery} onClose={() => { setFind(false); setQuery('') }} onJump={free} />}
      <div className="ch-scroll" ref={box} onScroll={onScroll} onPointerDown={touched} onPointerMove={e => { if (e.buttons) touched() }} onKeyDown={touched} onTouchMove={touched} onWheel={e => { touched(); if (e.deltaY < 0 && box.current!.scrollTop > 0) free() }} tabIndex={-1}>
        <div className="ch-col" ref={inner} role="log" aria-label="Conversation" aria-live="off">
          {slots.map(s => { if (!('i' in s)) return <div key={s.key} aria-hidden style={{ height: s.space, flex: 'none' }} />; const i = s.i, m = shown[i]; return (
            <div key={m.id} className="ch-turn-row" data-id={m.id}>{m.compacted ? <Compacted m={m} last={i === shown.length - 1} busy={busy} />
              : <MessageView m={m} index={i} last={i === shown.length - 1} busy={busy} artifacts={artifacts} checkpoint={cps.get(m.id)?.cp} laterChanges={!!cps.get(m.id)?.later} onUndone={reload} />}</div>
          ) })}
          {waiting && <Waiting since={shown[shown.length - 1]?.createdAt ?? Date.now()} brand={brand} modelKey={session.modelKey} />}
          <Compacting session={session} />
          {!busy && !pending && <Reverted session={session} />}
          {planned && <PlanOffer key={end.id} />}
          {mine.map(p => <PermissionCard key={p.requestId} request={p} />)}
        </div>
      </div>
      <AnimatePresence>{away && <motion.button type="button" className="ch-jump" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: .16 }} onClick={() => jump(true)}><ArrowDown size={14} aria-hidden />Jump to latest</motion.button>}</AnimatePresence>
      <p className="sr-only" role="status">{busy ? 'The AI is answering' : ''}{mine.length ? 'The AI needs your permission' : ''}</p>
    </div>
  )
}
