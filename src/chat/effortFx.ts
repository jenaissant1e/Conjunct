import { DOTS } from '../lib/limits'
import { Lru } from '../lib/lru'
import type { Brand } from '../lib/types'

/** The slider's power-up: 1 aura (high), 2 lightning too (extra high), 3 full blaze (maximum). */
export const tierOf = (e: string) => ({ high: 1, xhigh: 2, max: 3, ultra: 3 })[e.toLowerCase()] ?? 0

type Rgb = [number, number, number]
const LEVEL: Record<number, { rate: number; size: number; rise: number; bolts: number }> = {
  1: { rate: 24, size: 7, rise: 34, bolts: 0 },
  2: { rate: 42, size: 8, rise: 48, bolts: 5 },
  3: { rate: 60, size: 11, rise: 74, bolts: 7 },
}
/** What an AI's energy is made of. */
type Kind = 'flame' | 'star' | 'bubble' | 'pixel' | 'ray' | 'swirl'
export const ENERGY: Record<Brand, { kind: Kind; colors: string[] }> = {
  claude: { kind: 'ray', colors: ['#e8744a', '#ffb27d', '#d9512c'] },
  gemini: { kind: 'star', colors: ['#4b8bff', '#f2554a', '#fbbc2c', '#35b45c'] },
  antigravity: { kind: 'star', colors: ['#5b8dff', '#9b6bff', '#2fd3c5'] },
  openai: { kind: 'swirl', colors: ['#19c394', '#7df0cf', '#0f9c78'] },
  codex: { kind: 'swirl', colors: ['#19c394', '#7df0cf', '#0f9c78'] },
  grok: { kind: 'flame', colors: ['#e9eefb', '#8fa3c8', '#ffffff'] },
  deepseek: { kind: 'bubble', colors: ['#4d6bfe', '#7fb2ff', '#35d0ff'] },
  kimi: { kind: 'swirl', colors: ['#2f8dff', '#b7dcff', '#5a5cff'] },
  qwen: { kind: 'star', colors: ['#7a5cff', '#b69bff', '#4f7bff'] },
  zai: { kind: 'pixel', colors: ['#6f9dff', '#c9dcff', '#3f6cf0'] },
  minimax: { kind: 'flame', colors: ['#f0467a', '#ff8a5c', '#d42fb0'] },
  xiaomimimo: { kind: 'flame', colors: ['#ff7a1f', '#ffc04a', '#ff5a00'] },
  meta: { kind: 'swirl', colors: ['#1683ff', '#5cc8ff', '#7a5cff'] },
  nvidia: { kind: 'pixel', colors: ['#84d020', '#d2ff6e', '#4fa300'] },
  stepfun: { kind: 'ray', colors: ['#2fc3e8', '#a4f0ff', '#2f7df0'] },
  hunyuan: { kind: 'bubble', colors: ['#2f86ff', '#35d6e8', '#8fc4ff'] },
  longcat: { kind: 'star', colors: ['#3fdc7a', '#c6ff8a', '#19b5a0'] },
  opencode: { kind: 'pixel', colors: ['#ffb648', '#fff0c8', '#ff8a3d'] },
  api: { kind: 'ray', colors: ['#ffc933', '#fff2b0', '#ff9b1f'] },
}
const rgb = (h: string): Rgb => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as Rgb
const lift = (c: Rgb): Rgb => c.map(v => Math.round(v + (255 - v) * .65)) as Rgb
interface Bit { c: Rgb; spin: number; x: number; y: number; vx: number; vy: number; age: number; life: number; r: number }
interface Bolt { pts: [number, number][]; age: number }
const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`

/** One soft dot per colour, painted once and reused. */
const dots = new Lru<string, HTMLCanvasElement>('effect dots', DOTS)
function glow(c: Rgb) {
  const id = c.join(), had = dots.get(id)
  if (had) return had
  const d = document.createElement('canvas'), g = d.getContext('2d'); d.width = d.height = 32
  if (g) { const a = g.createRadialGradient(16, 16, 0, 16, 16, 16); a.addColorStop(0, rgba(lift(c), .75)); a.addColorStop(.5, rgba(c, .45)); a.addColorStop(1, rgba(c, 0)); g.fillStyle = a; g.fillRect(0, 0, 32, 32) }
  dots.set(id, d)
  return d
}
function shape(g: CanvasRenderingContext2D, kind: Kind, b: Bit, r: number, f: number) {
  g.save(); g.translate(b.x, b.y)
  if (kind === 'flame' || kind === 'swirl') {
    const h = kind === 'flame' ? r * 1.4 : r * .8
    g.globalAlpha = f; g.drawImage(glow(b.c), -r * .8, -h, r * 1.6, h * 2)
  } else if (kind === 'bubble') {
    g.strokeStyle = rgba(lift(b.c), .85 * f); g.fillStyle = rgba(b.c, .28 * f); g.lineWidth = 1; g.beginPath(); g.arc(0, 0, r * .5, 0, 7); g.fill(); g.stroke()
  } else if (kind === 'pixel') {
    const s = Math.max(1.5, Math.round(r * .55)); g.fillStyle = rgba(b.c, .9 * f); g.fillRect(-s / 2, -s / 2, s, s)
  } else if (kind === 'ray') {
    g.rotate(Math.atan2(b.vy, b.vx)); g.strokeStyle = rgba(lift(b.c), .85 * f); g.lineWidth = 1.8; g.lineCap = 'round'; g.beginPath(); g.moveTo(-r, 0); g.lineTo(r * .5, 0); g.stroke()
  } else {
    g.rotate(b.spin + b.age * 2.5); g.fillStyle = rgba(lift(b.c), .9 * f); g.beginPath(); g.moveTo(0, -r)
    for (const [qx, qy] of [[r, 0], [0, r], [-r, 0], [0, -r]]) g.quadraticCurveTo(0, 0, qx * .8, qy * .8)
    g.fill()
  }
  g.restore()
}

/** Draws on one small canvas. `at` is 0..1 along the track. Runs only while there is something to see. */
export function powerUp(canvas: HTMLCanvasElement, at: () => number, pad: number, track: number, brand: Brand) {
  const { kind, colors } = ENERGY[brand], ink = colors.map(rgb), main = ink[0], any = () => ink[Math.floor(Math.random() * ink.length)]
  const g = canvas.getContext('2d')
  let tier = 0, bits: Bit[] = [], bolts: Bolt[] = [], ring = -1, raf = 0, last = 0, due = 0
  const spot = () => { const w = canvas.clientWidth; return { x: pad + at() * (w - pad * 2), y: canvas.clientHeight - track / 2 - 28, w } }
  const bolt = (x: number, y: number, reach: number) => {
    const a = Math.random() * Math.PI * 2, pts: [number, number][] = [[x, y]]
    for (let i = 1; i <= 6; i++) pts.push([x + Math.cos(a) * reach * (i / 6) + (Math.random() - .5) * 9, y + Math.sin(a) * reach * .55 * (i / 6) + (Math.random() - .5) * 9])
    bolts.push({ pts, age: 0 })
  }
  const frame = (t: number) => {
    raf = 0
    if (!g) return
    const dt = Math.min(.05, last ? (t - last) / 1000 : .016), dpr = Math.min(1.5, devicePixelRatio || 1), { x, y, w } = spot(), h = canvas.clientHeight
    last = t
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr) }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.globalCompositeOperation = 'lighter'
    const k = LEVEL[tier] ?? LEVEL[1], hot = lift(main), pulse = ink[Math.floor(t / 260) % ink.length]
    if (tier) {
      const beat = 1 + Math.sin(t / (tier === 3 ? 70 : 180)) * .12, R = (18 + tier * 7) * beat, a = g.createRadialGradient(x, y, 4, x, y, R)
      a.addColorStop(0, rgba(hot, .5)); a.addColorStop(.45, rgba(tier === 3 ? pulse : main, .32)); a.addColorStop(1, rgba(main, 0)); g.fillStyle = a; g.fillRect(x - R, y - R, R * 2, R * 2)
      for (due += k.rate * dt; due >= 1; due--) {
        // At maximum the whole bar burns, not only the thumb.
        const bar = tier === 3 && Math.random() < .5, bx = bar ? pad + Math.random() * (x - pad) : x + (Math.random() - .5) * 22
        // Rays burst outward, swirls circle the thumb, the rest rises.
        const turn = Math.random() * Math.PI * 2, out = kind === 'ray' && !bar
        bits.push({ c: any(), spin: turn, x: bx, y: y + (bar ? -track / 2 + 3 : (Math.random() - .3) * 10), vx: out ? Math.cos(turn) * k.rise : (Math.random() - .5) * 16, vy: out ? Math.sin(turn) * k.rise * .8 : -k.rise * (.6 + Math.random() * .7), age: 0, life: .4 + Math.random() * .45, r: k.size * (bar ? .55 : .7 + Math.random() * .5) })
      }
      if (Math.random() < k.bolts * dt) bolt(x, y, 34 + tier * 8)
    }
    bits = bits.filter(b => (b.age += dt) < b.life)
    for (const b of bits) {
      if (kind === 'swirl') { b.x += Math.cos(b.spin + b.age * 9) * 95 * dt; b.y += Math.sin(b.spin + b.age * 9) * 60 * dt + b.vy * .35 * dt }
      else { b.x += (b.vx + (kind === 'bubble' ? Math.sin(b.spin + b.age * 12) * 26 : 0)) * dt; b.y += b.vy * dt }
      const f = 1 - b.age / b.life; shape(g, kind, b, b.r * (kind === 'flame' ? f : .5 + f * .5), f)
    }
    bolts = bolts.filter(b => (b.age += dt) < .16)
    for (const b of bolts) {
      const f = 1 - b.age / .16
      for (const [lw, c] of [[4, rgba(main, .4 * f)], [1.4, rgba([255, 255, 255], .9 * f)]] as const) { g.lineWidth = lw; g.strokeStyle = c; g.beginPath(); b.pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py))); g.stroke() }
    }
    if (ring >= 0) {
      ring += dt / .5
      if (ring >= 1) ring = -1
      else { const e = 1 - (1 - ring) ** 3; g.lineWidth = 3 * (1 - ring); g.strokeStyle = rgba(hot, .8 * (1 - ring)); g.beginPath(); g.ellipse(x, y, 10 + e * (40 + tier * 22), 8 + e * (18 + tier * 8), 0, 0, 7); g.stroke() }
    }
    if (tier || bits.length || bolts.length || ring >= 0) raf = requestAnimationFrame(frame)
    else { last = 0; g.clearRect(0, 0, w, h) }
  }
  return {
    set(next: number, burst: boolean) {
      if (next === tier) return
      const up = next > tier; tier = next
      if (up && burst) { ring = 0; const { x, y } = spot(); for (let i = 0; i < next * 7; i++) { const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 60 * next; bits.push({ c: any(), spin: a, x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v * .5 - 20, age: 0, life: .35 + Math.random() * .3, r: 6 }) } if (next > 1) for (let i = 0; i < next + 1; i++) bolt(x, y, 60) }
      if (!raf) raf = requestAnimationFrame(frame)
    },
    stop() { cancelAnimationFrame(raf); raf = 0; bits = []; bolts = [] },
  }
}
