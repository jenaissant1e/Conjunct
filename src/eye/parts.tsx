import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, Download, EyeOff, Globe, History, MonitorDot, Settings2 } from 'lucide-react'
import { isLocal } from '../tools/ext'
import { iconHost, isOwn } from './logic'
import { useEye, type Tab } from './store'

const OWN_ICON = { 'eye:history': History, 'eye:bookmarks': BookOpen, 'eye:downloads': Download, 'eye:settings': Settings2 }
/** A site's own icon, or a plain mark that says what kind of page it is. */
export function SiteIcon({ url, icon, size = 16, hidden }: { url: string; icon?: string; size?: number; hidden?: boolean }) {
  const kept = useEye(s => s.icons[iconHost(url)]), src = icon ?? kept
  if (isOwn(url)) { const I = OWN_ICON[url]; return <I size={size} aria-hidden /> }
  if (src) return <img className="ey-icon" src={src} width={size} height={size} alt="" draggable={false} />
  return hidden ? <EyeOff size={size} aria-hidden /> : isLocal(url) ? <MonitorDot size={size} aria-hidden /> : <Globe size={size} aria-hidden />
}
export const TabIcon = ({ t }: { t: Tab }) => <SiteIcon url={t.url} icon={t.icon} size={15} hidden={t.private} />

/** Eye's own mark. It follows the pointer a little on the start page. */
export function EyeMark({ size = 74, lively }: { size?: number; lively?: boolean }) {
  const ref = useRef<SVGSVGElement>(null), [at, setAt] = useState({ x: 0, y: 0 })
  useEffect(() => {
    if (!lively || matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced') return
    let raf = 0
    const move = (e: PointerEvent) => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { const r = ref.current?.getBoundingClientRect(); if (!r) return; const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260); setAt({ x: dx / d * 15 * k, y: dy / d * 8 * k }) }) }
    addEventListener('pointermove', move); return () => { cancelAnimationFrame(raf); removeEventListener('pointermove', move) }
  }, [lively])
  return (
    <svg ref={ref} className="ey-mark" width={size} height={size * .56} viewBox="170 112 172 96" aria-hidden>
      <path d="M178 160q78-78 156 0-78 78-156 0z" fill="currentColor" />
      <g style={{ transform: `translate(${at.x}px, ${at.y}px)` }}><circle cx="256" cy="160" r="25" fill="var(--accent)" /><circle cx="256" cy="160" r="10" fill="var(--bg-1)" /></g>
    </svg>
  )
}

export const Row = ({ children, onOpen, icon, title, sub, end }: { children?: ReactNode; onOpen?: (e: React.MouseEvent) => void; icon: ReactNode; title: string; sub: ReactNode; end?: ReactNode }) => (
  <li className="ey-row"><button type="button" className="ey-row-main" onClick={onOpen} onAuxClick={e => { if (e.button === 1) onOpen?.(e) }} disabled={!onOpen}><span className="ey-row-icon">{icon}</span><strong>{title}</strong><span>{sub}</span></button>{end}{children}</li>
)
