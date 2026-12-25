import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import type { Brand } from '../lib/types'
import { cx } from '../ui'
import { effortHint, lean, nearest, sortEfforts } from './logic/effort'
import { ENERGY, powerUp, tierOf } from './effortFx'
import { effortLabel } from './logic/models'
import './effort.css'

const SPRING = { type: 'spring', stiffness: 420, damping: 32, mass: .8 } as const

/** Thinking level: drag, click, or arrow keys. Only transforms move, and the choice is saved on release. */
export function EffortSlider({ brand, efforts, value, onChange, autoFocus }: { brand: Brand; efforts: string[]; value: string; onChange: (e: string) => void; autoFocus?: boolean }) {
  const stops = useMemo(() => sortEfforts(efforts), [efforts]), n = stops.length, saved = Math.max(0, stops.indexOf(value))
  const [at, setAt] = useState(saved), [drag, setDrag] = useState(false), dir = useRef(1), track = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion() || document.documentElement.dataset.motion === 'reduced'
  const p = useMotionValue(n > 1 ? saved / (n - 1) : 0), x = useTransform(p, v => `${v * 100}%`)
  const canvas = useRef<HTMLCanvasElement>(null), fx = useRef<ReturnType<typeof powerUp> | null>(null), tier = tierOf(stops[at] ?? value)
  useEffect(() => {
    if (reduced || n < 2 || !canvas.current) return
    const f = powerUp(canvas.current, () => p.get(), 28, 28, brand)
    fx.current = f; f.set(tierOf(stops[saved] ?? value), false)
    return () => { f.stop(); fx.current = null }
  }, [reduced, n, brand])
  useEffect(() => { fx.current?.set(tier, true) }, [tier])
  const go = (i: number) => { if (i === at) return; dir.current = i > at ? 1 : -1; setAt(i) }
  const settle = (i: number) => { const to = n > 1 ? i / (n - 1) : 0; if (reduced) p.set(to); else animate(p, to, SPRING) }
  useEffect(() => { if (!drag) { go(saved); settle(saved) } }, [saved, n])
  const where = (clientX: number) => { const r = track.current!.getBoundingClientRect(), pad = 14; return (clientX - r.left - pad) / Math.max(1, r.width - pad * 2) }
  const pick = (i: number) => { go(i); settle(i); if (stops[i] !== value) onChange(stops[i]) }
  const down = (e: React.PointerEvent) => {
    if (e.button) return
    e.currentTarget.setPointerCapture(e.pointerId); setDrag(true)
    const v = where(e.clientX); go(nearest(v, n)); settle(nearest(v, n))
  }
  const move = (e: React.PointerEvent) => { if (!drag) return; const v = where(e.clientX); p.stop(); if (reduced) p.set(nearest(v, n) / (n - 1)); else animate(p, lean(v, n), { type: 'spring', stiffness: 900, damping: 50, mass: .5 }); go(nearest(v, n)) }
  const up = () => { if (!drag) return; setDrag(false); pick(at) }
  const key = (e: React.KeyboardEvent) => {
    const to = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? at + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null
    if (to === null) return
    e.preventDefault(); e.stopPropagation(); pick(Math.max(0, Math.min(n - 1, to)))
  }
  const now = stops[at] ?? value, text = effortLabel(now)
  return (
    <div className="ef" data-tier={tier || undefined} style={{ '--ef-c': ENERGY[brand].colors[0], '--ef-2': ENERGY[brand].colors[1] } as CSSProperties}>
      <div className="ef-head">
        <span className="ef-title">Thinking</span>
        <span className="ef-now" aria-hidden><AnimatePresence initial={false} mode="popLayout" custom={dir.current}>
          <motion.b key={now} initial={{ opacity: 0, y: dir.current * 9 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: dir.current * -9 }} transition={{ duration: .18, ease: [.2, .8, .2, 1] }}>{text}</motion.b>
        </AnimatePresence></span>
      </div>
      {n > 1 && (
        <div className="ef-stage"><div ref={track} className={cx('ef-track', drag && 'is-drag', at === n - 1 && 'is-top')} role="slider" tabIndex={0} data-autofocus={autoFocus || undefined} aria-label="Thinking level" aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={at} aria-valuetext={text}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
          <motion.span className="ef-run" style={{ x }}><i className="ef-fill" /></motion.span>
          <span className="ef-dots">{stops.map((s, i) => <i key={s} className={cx(i <= at && 'is-on')} style={{ left: `${(i / (n - 1)) * 100}%` }} />)}</span>
          <motion.span className="ef-run" style={{ x }}><i className="ef-thumb" /></motion.span>
        </div><canvas ref={canvas} className="ef-fx" aria-hidden /></div>
      )}
      <p className="ef-hint">{effortHint(now)}</p>
    </div>
  )
}
