// Graph data and layout. Pure: the renderer in Graph3D.tsx only reads the arrays.
import type { VaultGraph } from '../lib/types'
export type GNode = VaultGraph['nodes'][number]

export interface Filter { folder: string; tag: string; author: '' | 'you' | 'ai'; tags: boolean; missing: boolean; around: string | null; steps: number }
export const NO_FILTER: Filter = { folder: '', tag: '', author: '', tags: true, missing: true, around: null, steps: 1 }

export function neighbours(g: Pick<VaultGraph, 'links'>): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>()
  const add = (a: string, b: string) => { let s = m.get(a); if (!s) m.set(a, (s = new Set())); s.add(b) }
  for (const l of g.links) if (l.source !== l.target) { add(l.source, l.target); add(l.target, l.source) }
  return m
}
export function within(near: Map<string, Set<string>>, start: string, steps: number): Set<string> {
  const seen = new Set([start])
  let edge = [start]
  for (let i = 0; i < steps; i++) { const next: string[] = []; for (const id of edge) for (const n of near.get(id) ?? []) if (!seen.has(n)) { seen.add(n); next.push(n) } edge = next }
  return seen
}
export function applyFilter(g: VaultGraph, f: Filter): VaultGraph {
  const near = neighbours(g), known = new Set(g.nodes.map(n => n.id))
  let keep = new Set(g.nodes.filter(n => {
    if (n.kind === 'tag') return f.tags
    if (n.kind === 'missing') return f.missing
    if (f.folder && n.folder !== f.folder && !n.folder.startsWith(f.folder + '/')) return false
    return !f.author || n.author === f.author
  }).map(n => n.id))
  if (f.tag && known.has(f.tag)) { const ok = near.get(f.tag) ?? new Set<string>(); keep = new Set([...keep].filter(id => id === f.tag || ok.has(id))) }
  if (f.around && known.has(f.around)) { const ok = within(near, f.around, f.steps); keep = new Set([...keep].filter(id => ok.has(id))); keep.add(f.around) }
  // Tags and missing notes only make sense next to a note that is still shown.
  if (f.folder || f.author || f.tag) {
    const notes = new Set(g.nodes.filter(n => n.kind === 'note' && keep.has(n.id)).map(n => n.id))
    keep = new Set([...keep].filter(id => notes.has(id) || id === f.tag || [...(near.get(id) ?? [])].some(x => notes.has(x))))
  }
  return { nodes: g.nodes.filter(n => keep.has(n.id)), links: g.links.filter(l => keep.has(l.source) && keep.has(l.target)) }
}

/** Small seeded generator, so the same vault always settles into the same shape. */
export function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 } }

/** Force layout in flat arrays: repulsion between all pairs, springs along links, a pull to the centre. */
export class Layout {
  pos: Float32Array<ArrayBuffer>; vel: Float32Array; alpha = 1
  private weight: Float32Array; private src: Uint16Array | Uint32Array; private dst: Uint16Array | Uint32Array; private rest: Float32Array; private pull: Float32Array
  readonly count: number
  constructor(nodes: GNode[], links: VaultGraph['links'], old?: Map<string, [number, number, number]>) {
    const n = (this.count = nodes.length), at = new Map(nodes.map((x, i) => [x.id, i])), rand = rng(n * 7919 + 17)
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3)
    const ok = links.filter(l => at.has(l.source) && at.has(l.target) && l.source !== l.target)
    this.src = Uint32Array.from(ok, l => at.get(l.source)!); this.dst = Uint32Array.from(ok, l => at.get(l.target)!)
    const deg = new Float32Array(n)
    for (let i = 0; i < ok.length; i++) { deg[this.src[i]]++; deg[this.dst[i]]++ }
    this.weight = Float32Array.from(nodes, (_, i) => 1 + Math.min(deg[i], 24) * 0.12)
    this.pull = Float32Array.from(ok, (_, i) => 0.55 / Math.max(1, Math.min(deg[this.src[i]], deg[this.dst[i]])) + 0.05)
    this.rest = Float32Array.from(ok, (_, i) => 26 + Math.min(30, Math.sqrt(deg[this.src[i]] + deg[this.dst[i]]) * 4))
    const known = nodes.map(x => old?.get(x.id)), near = neighbours({ links: ok })
    nodes.forEach((x, i) => {
      let p = known[i]
      if (!p && old) for (const o of near.get(x.id) ?? []) { const q = old.get(o); if (q) { p = [q[0] + (rand() - 0.5) * 24, q[1] + (rand() - 0.5) * 24, q[2] + (rand() - 0.5) * 24]; break } }
      if (!p) { // even spread inside a ball
        const r = 16 * Math.cbrt(n) * Math.cbrt(rand()), u = rand() * 2 - 1, a = rand() * Math.PI * 2, k = Math.sqrt(1 - u * u)
        p = [r * k * Math.cos(a), r * u, r * k * Math.sin(a)]
      }
      this.pos.set(p, i * 3)
    })
    if (old && known.filter(Boolean).length > n * 0.7) this.alpha = 0.25
  }
  get settled() { return this.alpha < 0.012 }
  step() {
    const { pos, vel, weight, src, dst, count: n } = this, a = (this.alpha *= 0.977), push = 620 * a
    for (let i = 0; i < n; i++) {
      const ix = i * 3, x = pos[ix], y = pos[ix + 1], z = pos[ix + 2], wi = weight[i]
      let fx = 0, fy = 0, fz = 0
      for (let j = i + 1, jx = ix + 3; j < n; j++, jx += 3) {
        const dx = x - pos[jx], dy = y - pos[jx + 1], dz = z - pos[jx + 2], d2 = dx * dx + dy * dy + dz * dz + 12
        if (d2 > 90000) continue
        const f = push / (d2 * Math.sqrt(d2)) * 6, fj = f * wi, fi = f * weight[j]
        fx += dx * fi; fy += dy * fi; fz += dz * fi
        vel[jx] -= dx * fj; vel[jx + 1] -= dy * fj; vel[jx + 2] -= dz * fj
      }
      const g = 0.022 * a
      vel[ix] += fx - x * g; vel[ix + 1] += fy - y * g; vel[ix + 2] += fz - z * g
    }
    for (let l = 0; l < src.length; l++) {
      const i = src[l] * 3, j = dst[l] * 3, dx = pos[j] - pos[i], dy = pos[j + 1] - pos[i + 1], dz = pos[j + 2] - pos[i + 2]
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1, f = ((d - this.rest[l]) / d) * this.pull[l] * a, w = weight[src[l]] / (weight[src[l]] + weight[dst[l]])
      vel[i] += dx * f * (1 - w); vel[i + 1] += dy * f * (1 - w); vel[i + 2] += dz * f * (1 - w)
      vel[j] -= dx * f * w; vel[j + 1] -= dy * f * w; vel[j + 2] -= dz * f * w
    }
    for (let i = 0; i < pos.length; i++) { vel[i] = Math.max(-18, Math.min(18, vel[i] * 0.62)); pos[i] += vel[i] }
  }
  /** Radius that holds nearly every node, for framing the camera. */
  radius() {
    const d: number[] = []
    for (let i = 0; i < this.pos.length; i += 3) d.push(Math.hypot(this.pos[i], this.pos[i + 1], this.pos[i + 2]))
    d.sort((a, b) => a - b)
    return Math.max(40, d[Math.floor(d.length * 0.96)] ?? d[d.length - 1] ?? 40)
  }
}
/** Sphere radius in world units. */
export const nodeSize = (n: GNode) => (n.kind === 'tag' ? 1.7 : n.kind === 'missing' ? 1.5 : 2.3) + Math.min(5.2, Math.sqrt(n.degree) * (n.kind === 'note' ? 0.92 : 0.45))

export interface Label { i: number; x: number; y: number; w: number; h: number; p: number }
/** Picks labels by priority and drops any that would sit on top of one already placed. */
export function placeLabels(c: Label[], max: number): Label[] {
  const out: Label[] = []
  for (const l of c.sort((a, b) => b.p - a.p)) {
    if (out.length >= max) break
    if (out.every(o => Math.abs(o.x - l.x) * 2 > o.w + l.w + 10 || Math.abs(o.y - l.y) * 2 > o.h + l.h + 4)) out.push(l)
  }
  return out
}
