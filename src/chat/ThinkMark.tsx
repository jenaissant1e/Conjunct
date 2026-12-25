import { memo, type CSSProperties, type ReactNode } from 'react'
import { BRAND } from '../lib/brand'
import type { Brand } from '../lib/types'
import './thinking.css'

const n = (count: number) => Array.from({ length: count }, (_, i) => i)
const at = (i: number, more?: CSSProperties) => ({ '--i': i, ...more }) as CSSProperties
// The centre comes from transform-origin in thinking.css; naming it here too would shift everything twice.
const spin = (i: number, of: number) => `rotate(${(360 / of) * i})`
const STAR = 'M12 2.5C12.7 8.6 15.4 11.3 21.5 12 15.4 12.7 12.7 15.4 12 21.5 11.3 15.4 8.6 12.7 2.5 12 8.6 11.3 11.3 8.6 12 2.5Z'
const LOOP = 'M12 12C9.6 8.4 7.9 7 6 7a5 5 0 0 0 0 10c1.9 0 3.6-1.4 6-5s4.1-5 6-5a5 5 0 0 1 0 10c-1.9 0-3.6-1.4-6-5Z'

/** Small moving drawings of our own, one per AI company: a nod to its name, not its logo. */
const MARKS: Record<Brand, ReactNode> = {
  // a spark whose rays breathe one after another
  claude: <g className="tk-turn">{n(10).map(i => <g key={i} transform={spin(i, 10)}><path className="tk-ray" style={at(i)} d="M12 9V3.2" /></g>)}</g>,
  // a star that turns over, with two small ones twinkling next to it
  gemini: <><path className="tk-star tk-fill" d={STAR} /><circle className="tk-twinkle tk-fill" style={at(0)} cx="19.6" cy="4.6" r="1.4" /><circle className="tk-twinkle tk-fill" style={at(2)} cx="4.4" cy="19.2" r="1.1" /></>,
  // pebbles lifting off the ground
  antigravity: <><path className="tk-dim" d="M4 20.5h16" />{n(3).map(i => <circle key={i} className="tk-lift tk-fill" style={at(i)} cx={6.5 + i * 5.5} cy="17" r={i === 1 ? 2.4 : 1.7} />)}</>,
  // six petals opening and closing
  openai: <g className="tk-turn">{n(6).map(i => <g key={i} transform={spin(i, 6)}><ellipse className="tk-petal" style={at(i)} cx="12" cy="7.2" rx="2.7" ry="4.2" /></g>)}</g>,
  codex: <g className="tk-turn">{n(6).map(i => <g key={i} transform={spin(i, 6)}><ellipse className="tk-petal" style={at(i)} cx="12" cy="7.2" rx="2.7" ry="4.2" /></g>)}</g>,
  // light going round a black hole
  grok: <><circle className="tk-fill tk-core" cx="12" cy="12" r="3.4" /><g className="tk-orbit"><path d="M12 3.4a8.6 8.6 0 0 1 8.6 8.6" /><circle className="tk-fill" cx="12" cy="3.4" r="1.5" /></g><circle className="tk-dim" cx="12" cy="12" r="8.6" /></>,
  // waves, and a bubble coming up
  deepseek: <>{n(2).map(i => <path key={i} className="tk-wave" style={at(i)} d={`M-4 ${14 + i * 5}q2-3 4 0t4 0 4 0 4 0 4 0 4 0 4 0 4 0`} />)}<circle className="tk-bubble" cx="14" cy="12" r="1.9" /></>,
  // the moon going through its phases
  kimi: <><circle className="tk-dim" cx="12" cy="12" r="8.4" /><g className="tk-moon"><circle className="tk-fill" cx="12" cy="12" r="8.4" /><circle className="tk-shade" cx="12" cy="12" r="8.8" /></g></>,
  // triangles folding over each other
  qwen: <>{n(2).map(i => <path key={i} className={i ? 'tk-back' : 'tk-forth'} d="M12 3.2 19.6 16.4H4.4Z" />)}</>,
  // a Z drawn in one stroke
  zai: <><path className="tk-dim" d="M5 5h14L5 19h14" /><path className="tk-draw" pathLength="100" d="M5 5h14L5 19h14" /></>,
  // a sound level
  minimax: <>{n(5).map(i => <path key={i} className="tk-bar" style={at(i)} d={`M${4 + i * 4} 4v16`} />)}</>,
  // two curious eyes
  xiaomimimo: <>{[7.2, 16.8].map(x => <g key={x} className="tk-eye"><circle cx={x} cy="12" r="4.2" /><circle className="tk-pupil tk-fill" cx={x} cy="12" r="1.7" /></g>)}</>,
  // an endless ribbon
  meta: <><path className="tk-dim" d={LOOP} /><path className="tk-run" pathLength="100" d={LOOP} /></>,
  // cores lighting up
  nvidia: <>{n(9).map(i => <rect key={i} className="tk-cell tk-fill" style={at((i * 4) % 9)} x={3.5 + (i % 3) * 6} y={3.5 + Math.floor(i / 3) * 6} width="5" height="5" rx="1.2" />)}</>,
  // stairs, and someone climbing them
  stepfun: <><path className="tk-dim" d="M3 20h4.5v-4.5H12V11h4.5V6.5H21" /><circle className="tk-climb tk-fill" cx="5" cy="16.8" r="2" /></>,
  // two arms of a galaxy
  hunyuan: <g className="tk-orbit">{n(2).map(i => <g key={i} transform={spin(i, 2)}><path className="tk-arm" d="M12 12c0-3.4 2.2-5.6 5-5.6 2.3 0 4 1.9 4 4.3" /><circle className="tk-fill" cx="21" cy="10.7" r="1.2" /></g>)}</g>,
  // a cat that gets longer
  longcat: <><path className="tk-body" d="M7.5 21V9M16.5 21V9" /><g className="tk-head"><path className="tk-fill tk-ears" d="M6.5 10.5V3.2l3.2 2.6h4.6l3.2-2.6v7.3a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3Z" /></g></>,
  // brackets with a cursor
  opencode: <><path className="tk-open" d="M8 5 3 12l5 7" /><path className="tk-close" d="m16 5 5 7-5 7" /><path className="tk-caret" d="M12 8.5v7" /></>,
  api: <><path className="tk-open" d="M8 5 3 12l5 7" /><path className="tk-close" d="m16 5 5 7-5 7" /><path className="tk-caret" d="M12 8.5v7" /></>,
}

export const ThinkMark = memo(function ThinkMark({ brand, size = 18 }: { brand: Brand; size?: number }) {
  return <svg className={`tk-mark tk-${brand}`} style={{ '--tk': BRAND[brand]?.accent } as CSSProperties} width={size} height={size} viewBox="0 0 24 24" aria-hidden>{MARKS[brand] ?? MARKS.opencode}</svg>
})
