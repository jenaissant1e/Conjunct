import './christmas.css'
import { useEffect } from 'react'
import { useStore } from '../lib/store'
import { useSeason } from '../chat/work'

// Fixed places and speeds, so the snow never changes between draws.
const FLAKES = Array.from({ length: 16 }, (_, i) => ({ left: (i * 37 + 11) % 100, size: 2 + (i * 7) % 4, time: 18 + (i * 5) % 14, wait: -((i * 13) % 31), sway: ((i * 17) % 40) - 20 }))
const BULBS = { christmas: ['#ff4d4f', '#ffc53d', '#37d67a', '#4da3ff'], newyear: ['#ffd76a', '#fff3c4', '#f0b429', '#ffe9a8'] }
// Three quiet fireworks, one after the other: place, colour, wait.
const BURSTS: [number, number, string, number][] = [[24, 26, '#ffd76a', 0], [74, 20, '#8fb8ff', 3.6], [52, 14, '#ff9ec4', 7.2]]
/** Lights along the top of the window, and snow or fireworks on the start screens, where nobody is reading. */
export function Christmas() {
  const on = useSeason(), home = useStore(s => s.view === 'home')
  useEffect(() => { document.documentElement.setAttribute('data-season', on ?? 'none') }, [on])
  if (!on) return null
  return <div className="xm" aria-hidden>
    <div className="xm-lights">{Array.from({ length: 48 }, (_, i) => <i key={i} style={{ background: BULBS[on][i % 4], color: BULBS[on][i % 4], animationDelay: `${(i % 4) * .7}s` }} />)}</div>
    {home && on === 'newyear' && BURSTS.map(([x, y, c, wait], k) => <div key={k} className="xm-burst" style={{ left: `${x}%`, top: `${y}%`, color: c }}>{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ '--a': `${i * 360 / 14}deg`, animationDelay: `${wait}s` } as React.CSSProperties} />)}</div>)}
    {home && on === 'christmas' && <div className="xm-snow">{FLAKES.map((f, i) => <i key={i} style={{ left: `${f.left}%`, width: f.size, height: f.size, animationDuration: `${f.time}s`, animationDelay: `${f.wait}s`, '--sway': `${f.sway}px` } as React.CSSProperties} />)}</div>}
  </div>
}
