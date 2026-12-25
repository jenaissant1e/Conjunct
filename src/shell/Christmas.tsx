import './christmas.css'
import { useEffect } from 'react'
import { useStore } from '../lib/store'
import { useChristmas } from '../chat/work'

// Fixed places and speeds, so the snow never changes between draws.
const FLAKES = Array.from({ length: 34 }, (_, i) => ({ left: (i * 37 + 11) % 100, size: 2 + (i * 7) % 4, time: 11 + (i * 5) % 12, wait: -((i * 13) % 23), sway: ((i * 17) % 40) - 20 }))
const BULBS = ['#ff4d4f', '#ffc53d', '#37d67a', '#4da3ff']
/** Lights along the top of the window, and snow on the start screens, where nobody is reading. */
export function Christmas() {
  const on = useChristmas(), home = useStore(s => s.view === 'home')
  useEffect(() => { document.documentElement.toggleAttribute('data-christmas', on) }, [on])
  if (!on) return null
  return <div className="xm" aria-hidden>
    <div className="xm-lights">{Array.from({ length: 48 }, (_, i) => <i key={i} style={{ background: BULBS[i % 4], color: BULBS[i % 4], animationDelay: `${(i % 4) * .7}s` }} />)}</div>
    {home && <div className="xm-snow">{FLAKES.map((f, i) => <i key={i} style={{ left: `${f.left}%`, width: f.size, height: f.size, animationDuration: `${f.time}s`, animationDelay: `${f.wait}s`, '--sway': `${f.sway}px` } as React.CSSProperties} />)}</div>}
  </div>
}
