import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { type Bucket, calendar, type Day, full, KINDS, parseDay, short, ticks } from './usage'
import type { UsageRow } from '../lib/types'

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null), [w, setW] = useState(0)
  useEffect(() => { const el = ref.current!, ro = new ResizeObserver(() => setW(Math.floor(el.clientWidth))); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect() }, [])
  return [ref, w] as const
}
/** Tooltip inside the chart box; kept within its width. */
function Tip({ x, y, w, children }: { x: number; y: number; w: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), [half, setHalf] = useState(95), [below, setBelow] = useState(false)
  useLayoutEffect(() => { // above the mark, unless that would run off the top of the page
    const el = ref.current!, page = el.closest('.tl')?.getBoundingClientRect().top ?? 0
    setHalf(el.offsetWidth / 2); setBelow(el.parentElement!.getBoundingClientRect().top + y - el.offsetHeight - 12 < page)
  }, [children, y])
  return <div ref={ref} className={`tl-tip${below ? ' is-below' : ''}`} style={{ left: Math.max(half, Math.min(w - half, x)), top: y }}>{children}</div>
}
const TipRows = ({ r, top }: { r: UsageRow; top?: string }) => (
  <><b>{full(r.total)} tokens</b><dl>{KINDS.map(k => <div key={k.key}><dt>{k.label}</dt><dd>{full(r[k.key])}</dd></div>)}<div><dt>Turns</dt><dd>{full(r.turns)}</dd></div>{top && <div><dt>Most used</dt><dd>{top}</dd></div>}</dl></>
)
const dayName = (d: string) => parseDay(d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const say = (when: string, r: UsageRow) => `${when}: ${full(r.total)} tokens, ${full(r.turns)} turns`

/** One square per day for the last year, darker or brighter with more tokens. */
export function Activity({ days, today, nameOf }: { days: Day[]; today: string; nameOf(m?: string): string | undefined }) {
  const [box, w] = useWidth(), { cols, months, cuts } = useMemo(() => calendar(days, parseDay(today)), [days, today]), [at, setAt] = useState<[number, number] | null>(null)
  const left = 30, top = 18, pitch = Math.max(8, Math.min(18, Math.floor((w - left) / cols.length))), gap = pitch > 11 ? 3 : 2, size = pitch - gap, cell = at ? cols[at[0]]?.[at[1]] : null
  const move = (e: React.PointerEvent) => { const r = e.currentTarget.getBoundingClientRect(), c = Math.floor((e.clientX - r.left - left) / pitch), d = Math.floor((e.clientY - r.top - top) / pitch), x = cols[c]?.[d]; const next = x && !x.future ? ([c, d] as [number, number]) : null; if (next?.[0] !== at?.[0] || next?.[1] !== at?.[1]) setAt(next) }
  const key = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[e.key]
    if (e.key === 'Escape') return setAt(null); if (!step) return
    e.preventDefault(); const i = Math.max(0, (at ? at[0] * 7 + at[1] : cols.length * 7 - 1) + step), c = cols[Math.floor(i / 7)]?.[i % 7]; if (c && !c.future) setAt([Math.floor(i / 7), i % 7])
  }
  const last = () => { const c = cols.length - 1, d = cols[c].filter(x => !x.future).length - 1; return [c, d] as [number, number] }
  return (
    <div className="tl-chart" ref={box}>
      {w > 0 && <svg width={left + cols.length * pitch} height={top + 7 * pitch} tabIndex={0} role="img" aria-label="Tokens per day for the last year. Use the arrow keys to read each day." onPointerMove={move} onPointerLeave={() => setAt(null)} onFocus={e => { if (!at && e.currentTarget.matches(':focus-visible')) setAt(last()) }} onBlur={() => setAt(null)} onKeyDown={key}>
        {months.map(m => <text key={m.col} x={left + m.col * pitch} y={10} className="tl-axis">{m.label}</text>)}
        {[1, 3, 5].map(d => <text key={d} x={0} y={top + d * pitch + size / 2 + 4} className="tl-axis">{['', 'Mon', '', 'Wed', '', 'Fri'][d]}</text>)}
        {cols.map((c, i) => c.map((x, j) => !x.future && <rect key={x.date} x={left + i * pitch} y={top + j * pitch} width={size} height={size} rx={size > 9 ? 3 : 2} className={`tl-day l${x.level}${at?.[0] === i && at[1] === j ? ' is-at' : ''}`} />))}
      </svg>}
      {cell && at && <Tip x={left + at[0] * pitch + size / 2} y={top + at[1] * pitch} w={w}><span>{dayName(cell.date)}</span>{cell.day.turns ? <TipRows r={cell.day} top={nameOf(cell.day.topModel)} /> : <b>No tokens spent</b>}</Tip>}
      <div className="tl-scale" aria-hidden><span>Less</span>{[0, 1, 2, 3, 4].map(l => <i key={l} className={`l${l}`} title={l === 0 ? 'No tokens' : l === 1 ? `Under ${short(cuts[0])}` : l === 4 ? `${short(cuts[2])} or more` : `${short(cuts[l - 2])} to ${short(cuts[l - 1])}`} />)}<span>More</span></div>
      <span className="sr-only" role="status">{cell ? say(dayName(cell.date), cell.day) : ''}</span>
    </div>
  )
}

/** Tokens over time: one bar per day, week or month. */
export function Bars({ list }: { list: Bucket[] }) {
  const [box, w] = useWidth(), [at, setAt] = useState<number | null>(null), H = 200, left = 46, top = 10, bottom = 26, y = useMemo(() => ticks(Math.max(...list.map(b => b.total), 0)), [list]), max = y[y.length - 1], inner = Math.max(10, w - left), band = inner / list.length, bw = Math.max(2, Math.min(24, band - 2)), h = H - top - bottom
  const px = useCallback((n: number) => (n / max) * h, [max, h]), every = Math.max(1, Math.ceil(58 / band)), cur = at === null ? null : list[at]
  return (
    <div className="tl-chart" ref={box}>
      {w > 0 && <svg width={w} height={H} tabIndex={0} role="img" aria-label="Tokens over time. Use the left and right arrow keys to read each bar."
        onPointerMove={e => { const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - left) / band); setAt(i >= 0 && i < list.length ? i : null) }} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setAt(list.length - 1) }}
        onKeyDown={e => { const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (d) { e.preventDefault(); setAt(Math.max(0, Math.min(list.length - 1, (at ?? list.length - 1) + d))) } }}>
        {y.map(t => <g key={t}><line x1={left} x2={w} y1={top + h - px(t) + 0.5} y2={top + h - px(t) + 0.5} className="tl-grid" /><text x={left - 10} y={top + h - px(t) + 4} textAnchor="end" className="tl-axis">{short(t)}</text></g>)}
        {at !== null && <rect x={left + at * band} y={top} width={band} height={h} className="tl-band" />}
        {list.map((b, i) => { const bh = b.total ? Math.max(2, px(b.total)) : 0, r = Math.min(4, bw / 2, bh), x = left + i * band + (band - bw) / 2, y0 = top + h; return bh > 0 && <path key={b.key} className={`tl-bar${at !== null && at !== i ? ' is-dim' : ''}`} d={`M${x} ${y0}V${y0 - bh + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${y0}z`} /> })}
        {list.map((b, i) => (list.length - 1 - i) % every === 0 && left + (i + 0.5) * band > left + 14 && <text key={b.key} x={Math.min(w - 18, left + (i + 0.5) * band)} y={H - 7} textAnchor="middle" className="tl-axis">{b.label}</text>)}
      </svg>}
      {cur && at !== null && <Tip x={left + (at + 0.5) * band} y={Math.max(20, top + h - px(cur.total))} w={w}><span>{cur.long}</span>{cur.turns ? <TipRows r={cur} /> : <b>No tokens spent</b>}</Tip>}
      <span className="sr-only" role="status">{cur ? say(cur.long, cur) : ''}</span>
    </div>
  )
}
