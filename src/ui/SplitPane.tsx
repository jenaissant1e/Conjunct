import { useEffect, useRef, type ReactNode } from 'react'
import { cx } from './controls'
/** Two panes with a draggable divider. `side` names the pane that `size` (px) applies to; the other one fills the rest. A falsy child is simply not shown. */
export function SplitPane({ side, size, min, max, onSize, children, className }: { side: 'left' | 'right' | 'top' | 'bottom'; size: number; min: number; max: number; onSize: (n: number) => void; children: [ReactNode, ReactNode]; className?: string }) {
  const box = useRef<HTMLDivElement>(null), live = useRef(size), first = side === 'left' || side === 'top', row = side === 'left' || side === 'right'
  const [a, b] = children, both = !!a && !!b
  const clamp = (n: number) => { const r = box.current?.getBoundingClientRect(), total = r ? (row ? r.width : r.height) : Infinity; return Math.round(Math.max(min, Math.min(n, max, Math.max(min, total - 160)))) }
  const apply = (n: number) => { live.current = clamp(n); box.current?.style.setProperty('--size', `${live.current}px`) }
  useEffect(() => { apply(size) }, [size, min, max, both])
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button) return
    const h = e.currentTarget, from = row ? e.clientX : e.clientY, base = live.current; h.setPointerCapture(e.pointerId); h.classList.add('is-drag'); document.body.classList.add(row ? 'ui-resize-x' : 'ui-resize-y')
    let raf = 0, at = from
    const move = (ev: PointerEvent) => { at = row ? ev.clientX : ev.clientY; raf ||= requestAnimationFrame(() => { raf = 0; apply(base + (at - from) * (first ? 1 : -1)) }) }
    const up = () => { cancelAnimationFrame(raf); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); h.classList.remove('is-drag'); document.body.classList.remove('ui-resize-x', 'ui-resize-y'); if (at !== from) { apply(base + (at - from) * (first ? 1 : -1)); onSize(live.current) } }
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up)
  }
  return (
    <div ref={box} className={cx('ui-split', row ? 'is-row' : 'is-col', className)} style={{ '--size': `${size}px` } as React.CSSProperties}>
      {a && <div className={cx('ui-pane', both && first && 'is-sized')}>{a}</div>}
      {both && <div role="separator" tabIndex={0} aria-label="Resize" aria-orientation={row ? 'vertical' : 'horizontal'} aria-valuenow={size} aria-valuemin={min} aria-valuemax={max} className="ui-divider" onPointerDown={start} onKeyDown={e => {
        const d = (row ? { ArrowLeft: -16, ArrowRight: 16 } : { ArrowUp: -16, ArrowDown: 16 } as Record<string, number>)[e.key as never] as number | undefined
        if (d) { e.preventDefault(); apply(live.current + d * (first ? 1 : -1)); onSize(live.current) }
      }} />}
      {b && <div className={cx('ui-pane', both && !first && 'is-sized')}>{b}</div>}
    </div>
  )
}
