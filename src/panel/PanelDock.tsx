import './panel.css'
import { Activity, lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { PanelRight } from 'lucide-react'
import { useStore } from '../lib/store'
import { cx, IconButton, Spinner } from '../ui'
import { ErrorBoundary } from '../shell/ErrorBoundary'
import { isWork } from '../shell/state'
import { isShown, moving, setNarrow, setWidth, togglePanel, usePanel } from './state'

const Panel = lazy(() => import('./Panel'))
const NARROW = 720, MIN = 320, MAIN_MIN = 340
/** The screens with the side panel at their right. Without room for both, or maximised, the panel lies over the conversation. */
export function PanelDock({ children }: { children: ReactNode }) {
  const open = useStore(isShown), work = useStore(s => isWork(s.view)), space = useStore(s => s.space), { narrow, max } = usePanel(), size = usePanel(p => p.width[space])
  const box = useRef<HTMLDivElement>(null), [used, setUsed] = useState(false), cover = open && (narrow || max)
  if (open && !used) setUsed(true)
  useLayoutEffect(() => {
    const el = box.current!, look = () => { if (el.clientWidth) setNarrow(el.clientWidth < NARROW) }; look()
    const ro = new ResizeObserver(look); ro.observe(el); return () => ro.disconnect()
  }, [])
  const clamp = (n: number) => Math.round(Math.max(MIN, Math.min(n, (box.current?.clientWidth ?? 1200) - MAIN_MIN)))
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button) return
    const h = e.currentTarget, x0 = e.clientX, el = box.current!, from = clamp(size); let n = from, raf = 0
    h.setPointerCapture(e.pointerId); h.classList.add('is-drag'); document.body.classList.add('ui-resize-x'); moving(true)
    const move = (ev: PointerEvent) => { n = clamp(from + x0 - ev.clientX); raf ||= requestAnimationFrame(() => { raf = 0; el.style.setProperty('--pn-w', `${n}px`) }) }
    const up = () => { cancelAnimationFrame(raf); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); h.classList.remove('is-drag'); document.body.classList.remove('ui-resize-x'); el.style.setProperty('--pn-w', `${n}px`); moving(false); if (n !== from) setWidth(n) }
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up)
  }
  return (
    <div ref={box} className={cx('pn-dock', cover && 'is-cover')} style={{ '--pn-w': `${size}px` } as React.CSSProperties}>
      <div className="pn-main" inert={cover}>
        {children}
        {work && !open && <span className="pn-toggle"><IconButton label="Open the side panel" tip="left" aria-expanded={false} onClick={togglePanel}><PanelRight size={17} /></IconButton></span>}
      </div>
      {open && !cover && <div role="separator" tabIndex={0} aria-label="Resize the side panel" aria-orientation="vertical" aria-valuenow={size} aria-valuemin={MIN} className="ui-divider pn-divider" onPointerDown={drag} onKeyDown={e => { const d = e.key === 'ArrowLeft' ? 16 : e.key === 'ArrowRight' ? -16 : 0; if (d) { e.preventDefault(); setWidth(clamp(clamp(size) + d)) } }} />}
      {used && <Activity mode={open ? 'visible' : 'hidden'}>
        <aside className="pn-panel" aria-label="Side panel"><ErrorBoundary what="The side panel"><Suspense fallback={<div className="pn-wait"><Spinner size={16} label="Opening" /></div>}><Panel /></Suspense></ErrorBoundary></aside>
      </Activity>}
    </div>
  )
}
