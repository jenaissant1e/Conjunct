// The 3D memory graph. Everything is instanced: spheres, halos and links are one draw call each, labels are DOM.
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { VaultGraph } from '../lib/types'
import { type GNode, type Label, Layout, neighbours, nodeSize, placeLabels, rng } from './graph'

const FOG = `uniform vec3 uBg; uniform float uNear, uFar; float haze(float d){ return clamp((uFar-d)/(uFar-uNear),0.0,1.0); }`
const NODE_V = `attribute vec3 aPos,aColor; attribute float aSize,aLit,aHollow; uniform float uScale; varying vec2 vP; varying vec3 vC; varying float vL,vH,vD;
void main(){ vP=position.xy; vC=aColor; vL=aLit; vH=aHollow; vec4 m=modelViewMatrix*vec4(aPos,1.0); vD=-m.z; vec4 f=projectionMatrix*vec4(m.xy,min(m.z+aSize,-1.0),1.0); m.xy+=position.xy*aSize*uScale; gl_Position=projectionMatrix*m; gl_Position.z=f.z/f.w*gl_Position.w; }`   // depth of the sphere's front, so links end at its edge
const NODE_F = `${FOG} uniform float uDark; varying vec2 vP; varying vec3 vC; varying float vL,vH,vD;
void main(){ float r=length(vP), w=fwidth(r); float a=1.0-smoothstep(1.0-w*1.5,1.0,r); a*=mix(1.0,smoothstep(0.62-w,0.62+w,r),vH); if(a<0.02) discard;
 vec3 n=vec3(vP,sqrt(max(0.0,1.0-r*r))); float d=dot(n,normalize(vec3(-0.45,0.7,0.62)))*0.5+0.5;
 vec3 c=vC*mix(0.34,1.06,smoothstep(0.05,0.95,d)); c+=vC*pow(1.0-n.z,3.0)*0.4*uDark; c+=vec3(1.0)*pow(max(0.0,dot(n,normalize(vec3(-0.4,0.62,0.86)))),26.0)*0.3; c=mix(c,vC,vH);
 float f=haze(vD); c=mix(uBg,c,(0.12+0.88*f)*mix(0.16,1.0,min(vL,1.0))); gl_FragColor=vec4(c,a); }`
const HALO_F = `${FOG} uniform float uGlow,uAdd; varying vec2 vP; varying vec3 vC; varying float vL,vH,vD;
void main(){ float r=length(vP); if(r>1.0) discard; float a=pow(1.0-r,2.6)*uGlow*vL*vL*(1.0-vH)*haze(vD); gl_FragColor=mix(vec4(vC,a),vec4(vC*a,a),uAdd); }`
const LINK_V = `attribute vec3 aA,aB,aCa,aCb; attribute float aLit; uniform vec2 uView; uniform float uPx; varying vec3 vC; varying float vL,vD,vS;
vec3 at(float t){ vec3 d=aB-aA; vec3 u=cross(d,vec3(0.21,0.93,0.3)); float l=length(d); vec3 m=(aA+aB)*0.5+normalize(u+vec3(1e-4))*l*0.11; float k=1.0-t; return aA*k*k+m*2.0*k*t+aB*t*t; }
void main(){ float t=position.x; vec4 m=modelViewMatrix*vec4(at(t),1.0); vec4 p=projectionMatrix*m; vec4 q=projectionMatrix*modelViewMatrix*vec4(at(t+0.01),1.0);
 vec2 s=(q.xy/max(q.w,0.001)-p.xy/max(p.w,0.001))*uView; vec2 n=length(s)>1e-5?normalize(vec2(-s.y,s.x)):vec2(0.0,1.0); float w=(1.15+aLit*0.9)*uPx+1.0; p.xy+=n*position.y*w/uView*p.w;
 vC=mix(aCa,aCb,t); vL=aLit; vD=-m.z; vS=position.y; gl_Position=p; }`
const LINK_F = `${FOG} uniform float uInk; varying vec3 vC; varying float vL,vD,vS;
void main(){ float e=1.0-smoothstep(0.35,1.0,abs(vS)); float a=e*uInk*(vL<0.5?mix(0.12,1.0,vL*2.0):mix(1.0,3.0,vL*2.0-1.0))*(0.1+0.9*haze(vD)); gl_FragColor=vec4(vC,min(a,0.95)); }`
const DOT_V = `attribute float aSize; uniform float uPx; varying float vD; varying float vL; varying vec3 vC; uniform vec3 uColor; void main(){ vec4 m=modelViewMatrix*vec4(position,1.0); vD=-m.z; vL=1.0; vC=uColor; gl_PointSize=min(9.0*uPx,aSize*uPx*260.0/max(vD,1.0)); gl_Position=projectionMatrix*m; }`
const DOT_F = `${FOG} uniform float uAlpha; varying float vD; varying vec3 vC; void main(){ float r=length(gl_PointCoord-0.5)*2.0; if(r>1.0) discard; gl_FragColor=vec4(vC,(1.0-r*r)*uAlpha*(0.25+0.75*haze(vD))); }`
const RING_F = `varying vec2 vP; varying vec3 vC; varying float vL,vH,vD; void main(){ float r=length(vP), w=fwidth(r); float a=smoothstep(0.91-w,0.91+w,r)*(1.0-smoothstep(0.965-w,0.965+w,r)); if(a<0.01) discard; gl_FragColor=vec4(vC,a*vL); }`

type RGB = [number, number, number]
interface Palette { bg: RGB; you: RGB; ai: RGB; tag: RGB; missing: RGB; accent: RGB; dark: boolean }
/** Resolves any CSS colour (tokens, color-mix) to sRGB by letting the browser paint it. */
function readPalette(host: HTMLElement): Palette {
  const probe = document.createElement('span'); probe.style.display = 'none'; host.appendChild(probe)
  const cv = document.createElement('canvas'); cv.width = cv.height = 1
  const g = cv.getContext('2d', { willReadFrequently: true })!
  const get = (v: string): RGB => { probe.style.color = `var(${v})`; g.clearRect(0, 0, 1, 1); g.fillStyle = getComputedStyle(probe).color; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0] / 255, d[1] / 255, d[2] / 255] }
  const bg = get('--vt-space')
  const p = { bg, you: get('--vt-you'), ai: get('--vt-ai'), tag: get('--vt-quiet'), missing: get('--text-3'), accent: get('--accent'), dark: bg[0] * 0.3 + bg[1] * 0.6 + bg[2] * 0.1 < 0.5 }
  probe.remove()
  return p
}
const curve = (o: THREE.Vector3, p: Float32Array, a: number, b: number, t: number) => { // same curve as LINK_V
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2], bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2], dx = bx - ax, dy = by - ay, dz = bz - az
  const ux = dy * 0.3 - dz * 0.93, uy = dz * 0.21 - dx * 0.3, uz = dx * 0.93 - dy * 0.21, s = (Math.hypot(dx, dy, dz) * 0.11) / (Math.hypot(ux, uy, uz) || 1), k = 1 - t, m = 2 * k * t
  return o.set(ax * k * k + ((ax + bx) / 2 + ux * s) * m + bx * t * t, ay * k * k + ((ay + by) / 2 + uy * s) * m + by * t * t, az * k * k + ((az + bz) / 2 + uz * s) * m + bz * t * t)
}
const ease = (t: number) => 1 - Math.pow(1 - t, 3)
const SPARKS = 48, LABELS = 34

export interface SceneEvents { select(id: string | null): void; open(id: string): void; fail(): void }
export class GraphScene {
  private renderer: THREE.WebGLRenderer; private scene = new THREE.Scene(); private camera = new THREE.PerspectiveCamera(48, 1, 1, 12000); private controls: OrbitControls
  private fog = { uBg: { value: new THREE.Color() }, uNear: { value: 1 }, uFar: { value: 1000 } }; private px = { value: 1 }; private view = { value: new THREE.Vector2(1, 1) }
  private quad = new THREE.PlaneGeometry(2, 2); private strip: THREE.BufferGeometry
  private nodeGeo = new THREE.InstancedBufferGeometry(); private linkGeo = new THREE.InstancedBufferGeometry()
  private nodeMat: THREE.ShaderMaterial; private haloMat: THREE.ShaderMaterial; private linkMat: THREE.ShaderMaterial; private sparkMat: THREE.ShaderMaterial; private dustMat: THREE.ShaderMaterial; private ringMat: THREE.ShaderMaterial
  private sparkGeo = new THREE.BufferGeometry(); private dustGeo = new THREE.BufferGeometry(); private ringGeo = new THREE.InstancedBufferGeometry(); private ring: THREE.Mesh; private sparks: THREE.Points
  private nodes: GNode[] = []; private index = new Map<string, number>(); private near = new Map<string, Set<string>>(); private pairs: [number, number][] = []; private layout: Layout | null = null
  private sizes = new Float32Array(0); private lit = new Float32Array(0); private birth = new Float32Array(0); private widths = new Float32Array(0)
  private sx = new Float32Array(0); private sy = new Float32Array(0); private sr = new Float32Array(0); private sd = new Float32Array(0)
  private labelBox = document.createElement('div'); private labels: { el: HTMLDivElement; i: number }[] = []; private shown = new Set<string>(); private measure = document.createElement('canvas').getContext('2d')!
  private palette!: Palette; private hover = -1; private selected: string | null = null; private pointer: { x: number; y: number } | null = null; private down: { x: number; y: number } | null = null; private last = { id: '', t: 0 }
  private fly: { t: number; from: THREE.Vector3; look: THREE.Vector3; dir: THREE.Vector3; dist: number; id: string | null } | null = null
  private inset = 0; private insetNow = 0; private raf = 0; private clock = 0; private before = 0; private dirty = 2; private touched = -1e9; private born = false; private framed = false; private auto = true; private reduced = false; private inside = false; private onScreen = true; private w = 1; private h = 1; private radius = 200
  private off: (() => void)[] = []
  /** Milliseconds of script per frame, newest last. Read by the performance check. */
  readonly cost: number[] = []

  constructor(private host: HTMLElement, private ev: SceneEvents) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace
    const cv = this.renderer.domElement
    cv.className = 'vt-canvas'; cv.tabIndex = 0; cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Map of linked notes. Arrow keys turn it, plus and minus zoom. Use the list view to read it as text.')
    this.labelBox.className = 'vt-labels'; this.labelBox.setAttribute('aria-hidden', 'true')
    host.append(cv, this.labelBox)
    this.controls = new OrbitControls(this.camera, cv)
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.07, rotateSpeed: 0.62, zoomSpeed: 0.9, panSpeed: 0.7, autoRotateSpeed: 0.32, minDistance: 24 })
    const mat = (v: string, f: string, u: Record<string, THREE.IUniform>, o: THREE.ShaderMaterialParameters = {}) => new THREE.ShaderMaterial({ vertexShader: v, fragmentShader: f, uniforms: { ...this.fog, uPx: this.px, uView: this.view, ...u }, depthWrite: false, transparent: true, ...o })
    this.nodeMat = mat(NODE_V, NODE_F, { uScale: { value: 1 }, uDark: { value: 1 } }, { transparent: false, depthWrite: true, alphaToCoverage: true })
    this.haloMat = mat(NODE_V, HALO_F, { uScale: { value: 4.6 }, uGlow: { value: 0.5 }, uAdd: { value: 1 } })
    this.linkMat = mat(LINK_V, LINK_F, { uInk: { value: 0.3 } }, { side: THREE.DoubleSide })
    this.sparkMat = mat(DOT_V, DOT_F, { uColor: { value: new THREE.Color() }, uAlpha: { value: 1 } })
    this.dustMat = mat(DOT_V, DOT_F, { uColor: { value: new THREE.Color() }, uAlpha: { value: 0.3 } })
    this.ringMat = mat(NODE_V, RING_F, { uScale: { value: 1 } }, { depthTest: false })
    const seg = 14, v: number[] = [], ix: number[] = []
    for (let i = 0; i <= seg; i++) { v.push(i / seg, -1, 0, i / seg, 1, 0); if (i < seg) { const k = i * 2; ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2) } }
    this.strip = new THREE.BufferGeometry(); this.strip.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); this.strip.setIndex(ix)
    this.nodeGeo.setAttribute('position', this.quad.getAttribute('position')); this.nodeGeo.setIndex(this.quad.index); this.ringGeo.setAttribute('position', this.quad.getAttribute('position')); this.ringGeo.setIndex(this.quad.index)
    this.linkGeo.setAttribute('position', this.strip.getAttribute('position')); this.linkGeo.setIndex(this.strip.index)
    for (const [n, s] of [['aPos', 3], ['aColor', 3], ['aSize', 1], ['aLit', 1], ['aHollow', 1]] as const) this.ringGeo.setAttribute(n, new THREE.InstancedBufferAttribute(new Float32Array(s), s))
    this.ringGeo.instanceCount = 1
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3)); this.sparkGeo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(SPARKS).fill(1.5), 1))
    const r = rng(77), dust = new Float32Array(420 * 3), ds = new Float32Array(420)
    for (let i = 0; i < 420; i++) { const u = r() * 2 - 1, a = r() * 6.283, d = 0.7 + r() * 2.1, k = Math.sqrt(1 - u * u); dust.set([d * k * Math.cos(a), d * u, d * k * Math.sin(a)], i * 3); ds[i] = 0.7 + r() * 1.5 }
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(dust, 3)); this.dustGeo.setAttribute('aSize', new THREE.BufferAttribute(ds, 1))
    const add = (o: THREE.Object3D, order: number) => { o.frustumCulled = false; o.renderOrder = order; this.scene.add(o); return o }
    add(new THREE.Points(this.dustGeo, this.dustMat), 0); add(new THREE.Mesh(this.nodeGeo, this.nodeMat), 1); add(new THREE.Mesh(this.linkGeo, this.linkMat), 2); add(new THREE.Mesh(this.nodeGeo, this.haloMat), 3)
    this.sparks = add(new THREE.Points(this.sparkGeo, this.sparkMat), 4) as THREE.Points; this.ring = add(new THREE.Mesh(this.ringGeo, this.ringMat), 5) as THREE.Mesh; this.ring.visible = this.sparks.visible = false
    this.listen(cv)
    this.recolor(); this.resize()
  }

  private listen(cv: HTMLCanvasElement) {
    const on = <E extends Event>(t: EventTarget, n: string, f: (e: E) => void, o?: AddEventListenerOptions) => { t.addEventListener(n, f as EventListener, o); this.off.push(() => t.removeEventListener(n, f as EventListener, o)) }
    const spot = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    on<PointerEvent>(cv, 'pointermove', e => { this.pointer = spot(e); this.wake() })
    on(cv, 'pointerenter', () => { this.inside = true; this.wake() }); on(cv, 'pointerleave', () => { this.inside = false; this.pointer = null; this.wake() })
    on<PointerEvent>(cv, 'pointerdown', e => { this.down = e.button === 0 ? spot(e) : null; this.touch(); this.fly = null })
    on<PointerEvent>(cv, 'pointerup', e => {
      const p = spot(e), d = this.down; this.down = null
      if (!d || Math.hypot(p.x - d.x, p.y - d.y) > 5) return
      const now = performance.now()
      if (this.last.id && now - this.last.t < 380) { const id = this.last.id; this.last = { id: '', t: 0 }; return this.ev.open(id) }
      const i = this.pick(p); this.last = { id: i < 0 ? '' : this.nodes[i].id, t: now }
      this.ev.select(i < 0 ? null : this.nodes[i].id)
    })
    on(cv, 'wheel', () => { this.touch(); this.fly = null }, { passive: true })
    on<KeyboardEvent>(cv, 'keydown', e => {
      const o = this.camera.position.clone().sub(this.controls.target), up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3().crossVectors(up, o).normalize()
      if (e.key === 'ArrowLeft') o.applyAxisAngle(up, -0.14); else if (e.key === 'ArrowRight') o.applyAxisAngle(up, 0.14)
      else if (e.key === 'ArrowUp' && o.angleTo(up) > 0.3) o.applyAxisAngle(side, -0.12); else if (e.key === 'ArrowDown' && o.angleTo(up) < 2.8) o.applyAxisAngle(side, 0.12)
      else if (e.key === '+' || e.key === '=') o.multiplyScalar(0.86); else if (e.key === '-') o.multiplyScalar(1.16)
      else if (e.key === 'Enter' && this.selected) return this.ev.open(this.selected); else return
      e.preventDefault(); this.touch(); this.fly = null; this.camera.position.copy(this.controls.target).add(o); this.wake()
    })
    on(cv, 'webglcontextlost', e => { e.preventDefault(); this.ev.fail() })
    on(window, 'focus', () => this.wake()); on(window, 'blur', () => this.wake()); on(document, 'visibilitychange', () => this.wake())
    const ro = new ResizeObserver(() => this.resize()); ro.observe(this.host)
    const io = new IntersectionObserver(e => { this.onScreen = e[e.length - 1].isIntersecting; this.wake() }); io.observe(this.host)
    const mo = new MutationObserver(() => this.recolor()); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
    this.off.push(() => ro.disconnect(), () => io.disconnect(), () => mo.disconnect())
  }
  private touch() { this.auto = false; this.touched = performance.now(); this.wake() }
  private resize() {
    this.w = Math.max(1, this.host.clientWidth); this.h = Math.max(1, this.host.clientHeight)
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio)); this.renderer.setSize(this.w, this.h)
    this.px.value = this.renderer.getPixelRatio(); this.view.value.set(this.w * this.px.value, this.h * this.px.value); this.camera.aspect = this.w / this.h
    this.project(); this.paintOnce()
  }
  private project() { this.camera.setViewOffset(this.w, this.h, this.insetNow / 2, 0, this.w, this.h); this.camera.updateProjectionMatrix() }
  /** Re-reads the theme tokens. */
  recolor() {
    const p = (this.palette = readPalette(this.host)), c = this.fog.uBg.value
    c.setRGB(...p.bg, THREE.LinearSRGBColorSpace); this.renderer.setClearColor(c, 1)
    for (const m of [this.sparkMat, this.dustMat]) (m.uniforms.uColor.value as THREE.Color).setRGB(...(m === this.dustMat ? p.missing : p.accent), THREE.LinearSRGBColorSpace)
    this.nodeMat.uniforms.uDark.value = p.dark ? 1 : 0; this.haloMat.uniforms.uGlow.value = p.dark ? 0.34 : 0.2; this.haloMat.uniforms.uAdd.value = p.dark ? 1 : 0
    this.haloMat.blending = p.dark ? THREE.CustomBlending : THREE.NormalBlending; this.haloMat.blendSrc = THREE.OneFactor; this.haloMat.blendDst = THREE.OneFactor
    this.linkMat.uniforms.uInk.value = p.dark ? 0.24 : 0.36; this.dustMat.uniforms.uAlpha.value = p.dark ? 0.34 : 0.22
    ;(this.ringGeo.getAttribute('aColor') as THREE.InstancedBufferAttribute).set(p.accent).needsUpdate = true
    this.paint(); this.paintOnce()
  }
  private tone(n: GNode): RGB { const p = this.palette; return n.kind === 'tag' ? p.tag : n.kind === 'missing' ? p.missing : n.author === 'ai' ? p.ai : p.you }
  private paint() {
    const c = this.nodeGeo.getAttribute('aColor') as THREE.InstancedBufferAttribute | undefined
    if (!c || c.count !== this.nodes.length) return
    this.nodes.forEach((n, i) => c.set(this.tone(n), i * 3)); c.needsUpdate = true
    const a = this.linkGeo.getAttribute('aCa') as THREE.InstancedBufferAttribute, b = this.linkGeo.getAttribute('aCb') as THREE.InstancedBufferAttribute
    this.pairs.forEach(([s, t], i) => { a.set(this.tone(this.nodes[s]), i * 3); b.set(this.tone(this.nodes[t]), i * 3) }); a.needsUpdate = b.needsUpdate = true
  }
  setReduced(r: boolean) { this.reduced = r; this.wake() }
  /** Room taken by the side preview, so the chosen node stays in the middle of what is left. */
  setInset(px: number) { this.inset = px; this.wake() }

  setData(g: VaultGraph) {
    const old = new Map<string, [number, number, number]>(), oldLit = new Map<string, number>(), oldBirth = new Map<string, number>()
    if (this.layout) this.nodes.forEach((n, i) => { const p = this.layout!.pos; old.set(n.id, [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]); oldLit.set(n.id, this.lit[i]); oldBirth.set(n.id, this.birth[i]) })
    const n = g.nodes.length, first = !this.born
    this.nodes = g.nodes; this.index = new Map(g.nodes.map((x, i) => [x.id, i])); this.near = neighbours(g); this.hover = -1
    this.pairs = g.links.flatMap(l => { const a = this.index.get(l.source), b = this.index.get(l.target); return a === undefined || b === undefined || a === b ? [] : [[a, b] as [number, number]] })
    this.layout = new Layout(g.nodes, g.links, old.size ? old : undefined)
    if (!old.size) { const t = performance.now(); while (this.layout.alpha > (this.reduced ? 0.012 : 0.22) && performance.now() - t < 320) this.layout.step() }
    if (this.reduced) { const t = performance.now(); while (!this.layout.settled && performance.now() - t < 500) this.layout.step() }
    this.sizes = Float32Array.from(g.nodes, nodeSize); this.lit = Float32Array.from(g.nodes, x => oldLit.get(x.id) ?? 0.5)
    const p = this.layout.pos, R = this.layout.radius()
    this.birth = Float32Array.from(g.nodes, (x, i) => oldBirth.get(x.id) ?? (this.reduced ? -1e6 : first ? this.clock + Math.min(700, (Math.hypot(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]) / R) * 480) : this.clock + 60))
    this.measure.font = `500 12px ${getComputedStyle(this.host).fontFamily}`
    this.widths = Float32Array.from(g.nodes, x => this.measure.measureText(this.caption(x)).width)
    for (const k of ['sx', 'sy', 'sr', 'sd'] as const) this[k] = new Float32Array(n)
    const at = (geo: THREE.InstancedBufferGeometry, name: string, size: number, count: number, data = new Float32Array(size * count)) => { const a = new THREE.InstancedBufferAttribute(data, size); a.setUsage(THREE.DynamicDrawUsage); geo.setAttribute(name, a) }
    // Attributes change length with the data, so drop the old GPU buffers first.
    this.nodeGeo.dispose(); this.linkGeo.dispose()
    at(this.nodeGeo, 'aPos', 3, n, this.layout.pos); at(this.nodeGeo, 'aColor', 3, n); at(this.nodeGeo, 'aSize', 1, n); at(this.nodeGeo, 'aLit', 1, n); at(this.nodeGeo, 'aHollow', 1, n, Float32Array.from(g.nodes, x => (x.kind === 'missing' ? 1 : 0)))
    const m = this.pairs.length
    at(this.linkGeo, 'aA', 3, m); at(this.linkGeo, 'aB', 3, m); at(this.linkGeo, 'aCa', 3, m); at(this.linkGeo, 'aCb', 3, m); at(this.linkGeo, 'aLit', 1, m)
    this.nodeGeo.instanceCount = n; this.linkGeo.instanceCount = m
    this.paint(); this.moved()
    if (n && !this.framed) { this.framed = true; this.born = true; this.frame(false) }
    if (this.selected && !this.index.has(this.selected)) this.selected = null
    this.paintOnce(); this.wake()
  }
  private caption(n: GNode) { const t = n.kind === 'tag' && !n.title.startsWith('#') ? `#${n.title}` : n.title; return t.length > 30 ? t.slice(0, 29) + '…' : t }
  private moved() {
    if (!this.layout) return
    ;(this.nodeGeo.getAttribute('aPos') as THREE.InstancedBufferAttribute).needsUpdate = true
    const a = this.linkGeo.getAttribute('aA') as THREE.InstancedBufferAttribute, b = this.linkGeo.getAttribute('aB') as THREE.InstancedBufferAttribute, p = this.layout.pos
    for (let i = 0; i < this.pairs.length; i++) { const s = this.pairs[i][0] * 3, t = this.pairs[i][1] * 3; for (let k = 0; k < 3; k++) { a.array[i * 3 + k] = p[s + k]; b.array[i * 3 + k] = p[t + k] } }
    a.needsUpdate = b.needsUpdate = true
    this.radius += (this.layout.radius() - this.radius) * (this.dirty > 1 ? 1 : 0.1); this.controls.maxDistance = Math.max(600, this.radius * 6)
  }
  private fit() { return (this.radius * 1.24) / Math.tan((this.camera.fov * Math.PI) / 360) / Math.min(1, this.w / this.h) }
  /** Shows the whole graph. */
  frame(animate = true) {
    if (this.layout) this.radius = this.layout.radius()
    this.auto = true
    const dist = this.fit(), dir = animate ? this.camera.position.clone().sub(this.controls.target).normalize() : new THREE.Vector3(0.42, 0.3, 0.86).normalize()
    this.go(null, dir, dist, animate)
  }
  /** Highlights a node; `fly` also moves the camera to it. */
  select(id: string | null, fly = true) {
    this.selected = id && this.index.has(id) ? id : null
    if (this.selected && fly) { const i = this.index.get(this.selected)!, p = this.layout!.pos; this.touched = performance.now(); this.auto = false
      const far = [...(this.near.get(this.selected) ?? [])].map(x => { const j = this.index.get(x)!; return Math.hypot(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2]) }).sort((a, b) => a - b), mid = far[Math.floor(far.length * 0.6)] ?? 40
      this.go(this.selected, this.camera.position.clone().sub(this.controls.target).normalize(), Math.max(80 + this.sizes[i] * 6, Math.min(300, mid * 2.5)), true) }
    this.wake()
  }
  private go(id: string | null, dir: THREE.Vector3, dist: number, animate: boolean) {
    this.fly = { t: animate && !this.reduced ? 0 : 1, from: this.camera.position.clone(), look: this.controls.target.clone(), dir, dist, id }
    if (this.fly.t === 1) this.move(0)
    this.dirty = 2; this.wake()
  }
  private move(dt: number) {
    const f = this.fly!; f.t = Math.min(1, f.t + dt / 950)
    const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - Math.pow(-2 * f.t + 2, 3) / 2, to = new THREE.Vector3(), i = f.id ? this.index.get(f.id) : undefined
    if (i !== undefined) to.fromArray(this.layout!.pos, i * 3)
    this.controls.target.lerpVectors(f.look, to, k); this.camera.position.lerpVectors(f.from, to.clone().addScaledVector(f.dir, f.dist), k)
    if (f.t >= 1) this.fly = null
  }
  private pick(p: { x: number; y: number }) {
    let best = -1, bs = Infinity
    for (let i = 0; i < this.nodes.length; i++) { if (this.sd[i] <= 0) continue; const d = Math.hypot(this.sx[i] - p.x, this.sy[i] - p.y), r = Math.max(9, this.sr[i] + 4); if (d > r) continue; const s = d / r + this.sd[i] / 5000; if (s < bs) { bs = s; best = i } }
    return best
  }
  private get running() { return this.onScreen && !document.hidden && (document.hasFocus() || this.inside) }
  private wake() { this.dirty = Math.max(this.dirty, 1); if (!this.raf && this.running) { this.before = performance.now(); this.raf = requestAnimationFrame(this.tick) } }
  /** One still frame, also while the window is in the background (theme or size change). */
  private paintOnce() { this.dirty = 2; if (!this.raf && this.onScreen && !document.hidden) this.raf = requestAnimationFrame(t => { this.before = t; this.raf = 0; this.tick(t, true) }) }
  private tick = (t: number, once = false) => {
    this.raf = 0
    const start = performance.now(), dt = Math.min(50, Math.max(0, t - this.before)); this.before = t; this.clock += dt
    let busy = this.dirty > 0
    const lay = this.layout
    if (lay && !lay.settled) { const t0 = performance.now(); let k = 0; do lay.step(); while (!lay.settled && ++k < 2 && performance.now() - t0 < 3); this.moved(); busy = true; if (this.auto && !this.fly) { const o = this.camera.position.clone().sub(this.controls.target), d = o.length(); this.camera.position.copy(this.controls.target).addScaledVector(o, (d + (this.fit() - d) * 0.08) / d) } }
    if (this.fly) { this.move(dt); busy = true }
    if (Math.abs(this.inset - this.insetNow) > 0.5) { this.insetNow = this.reduced ? this.inset : this.insetNow + (this.inset - this.insetNow) * Math.min(1, dt / 130); this.project(); busy = true }
    this.controls.autoRotate = !this.reduced && !this.selected && this.hover < 0 && !this.down && t - this.touched > 25000
    if (this.controls.update(dt / 1000)) busy = true
    const h = this.pointer && !this.down ? this.pick(this.pointer) : -1
    if (h !== this.hover) { this.hover = h; busy = true; this.renderer.domElement.style.cursor = h < 0 ? '' : 'pointer' }
    if (this.glow(dt)) busy = true
    if (this.flow()) busy = true
    if (busy) {
      const d = this.camera.position.distanceTo(this.controls.target)
      this.fog.uNear.value = Math.max(1, d - this.radius * 0.75); this.fog.uFar.value = d + this.radius * 1.55
      this.scene.children[0].scale.setScalar(this.radius)
      this.camera.updateMatrixWorld(); this.locate(); this.name()
      this.renderer.render(this.scene, this.camera)
      this.dirty = 0
      this.cost.push(performance.now() - start); if (this.cost.length > 600) this.cost.shift()
    }
    if (!once && this.running) this.raf = requestAnimationFrame(this.tick)
    else if (once && this.running) this.wake()
  }
  /** Eases highlight, dimming and arrival per node. Returns true while something still changes. */
  private glow(dt: number) {
    const n = this.nodes.length
    if (!n) return false
    const focus = this.hover >= 0 ? this.nodes[this.hover].id : this.selected, near = focus ? this.near.get(focus) : undefined, k = this.reduced ? 1 : Math.min(1, dt / 110)
    const lit = this.nodeGeo.getAttribute('aLit') as THREE.InstancedBufferAttribute, size = this.nodeGeo.getAttribute('aSize') as THREE.InstancedBufferAttribute
    let moving = false
    for (let i = 0; i < n; i++) {
      const id = this.nodes[i].id, want = !focus ? (this.nodes[i].kind === 'note' ? 1 : 0.72) : id === focus ? 1.5 : near?.has(id) ? 1.12 : 0.14, age = this.clock - this.birth[i]
      if (Math.abs(want - this.lit[i]) > 0.004) { this.lit[i] += (want - this.lit[i]) * k; moving = true }
      let s = 1, l = this.lit[i]
      if (age < 2600) { moving = true; const u = Math.min(1, Math.max(0, age / 620)); s = u <= 0 ? 0 : 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2); if (this.clock > 3000) l += 1.1 * Math.max(0, 1 - age / 2600) * ease(u) }
      size.array[i] = this.sizes[i] * s; lit.array[i] = l
    }
    if (!moving && this.dirty < 1) return false
    lit.needsUpdate = size.needsUpdate = true
    const ll = this.linkGeo.getAttribute('aLit') as THREE.InstancedBufferAttribute, f = focus ? this.index.get(focus) : undefined
    for (let i = 0; i < this.pairs.length; i++) {
      const [a, b] = this.pairs[i], want = f === undefined ? 0.5 : a === f || b === f ? 1 : 0.02, cur = ll.array[i], v = Math.abs(want - cur) < 0.004 ? want : cur + (want - cur) * k
      ll.array[i] = Math.min(v, size.array[a] > 0.1 && size.array[b] > 0.1 ? 1 : 0)
    }
    ll.needsUpdate = true
    const s = this.selected ? this.index.get(this.selected) : undefined
    this.ring.visible = s !== undefined
    if (s !== undefined) { const set = (k: string, v: ArrayLike<number>) => { (this.ringGeo.getAttribute(k) as THREE.InstancedBufferAttribute).set(v).needsUpdate = true }; set('aPos', this.layout!.pos.subarray(s * 3, s * 3 + 3)); set('aSize', [this.sizes[s] * 1.55]); set('aLit', [0.9]) }
    return moving
  }
  /** Small lights running outward along the hovered node's links. */
  private flow() {
    const h = this.hover
    if (h < 0 || this.reduced) { const was = this.sparks.visible; this.sparks.visible = false; return was }
    const mine: [number, number, boolean][] = []
    for (const [a, b] of this.pairs) if (a === h || b === h) { mine.push([a, b, b === h]); if (mine.length >= SPARKS / 2) break }
    const p = this.sparkGeo.getAttribute('position') as THREE.BufferAttribute, v = new THREE.Vector3(), each = mine.length > 12 ? 1 : 2
    let c = 0
    mine.forEach(([a, b, back], i) => { for (let j = 0; j < each && c < SPARKS; j++) { const t = (this.clock / 2100 + i * 0.37 + j / each) % 1; curve(v, this.layout!.pos, a, b, back ? 1 - t : t); p.setXYZ(c++, v.x, v.y, v.z) } })
    this.sparkGeo.setDrawRange(0, c); p.needsUpdate = true; this.sparks.visible = c > 0
    return true
  }
  private locate() {
    const e = this.camera.matrixWorldInverse.clone().premultiply(this.camera.projectionMatrix).elements, p = this.layout?.pos, k = this.h / 2 / Math.tan((this.camera.fov * Math.PI) / 360)
    if (!p) return
    for (let i = 0; i < this.nodes.length; i++) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2], w = e[3] * x + e[7] * y + e[11] * z + e[15]
      this.sd[i] = w > 1 ? w : -1; this.sx[i] = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w * 0.5 + 0.5) * this.w; this.sy[i] = (0.5 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w * 0.5) * this.h; this.sr[i] = (this.sizes[i] * k) / w
    }
  }
  private name() {
    const focus = this.hover >= 0 ? this.nodes[this.hover].id : this.selected, near = focus ? this.near.get(focus) : undefined, c: Label[] = [], { uNear, uFar } = this.fog
    const clear = (i: number) => Math.min(1, Math.max(0, (uFar.value - this.sd[i]) / (uFar.value - uNear.value)))
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i], me = n.id === focus || n.id === this.selected
      if (this.sd[i] <= 0 || this.clock - this.birth[i] < 300 || (focus && !me && !near?.has(n.id)) || (!focus && this.sr[i] < 2.6)) continue
      const y = this.sy[i] + this.sr[i] + 12, x = this.sx[i], w = this.widths[i]
      if (x < w / 2 || x > this.w - w / 2 || y < 8 || y > this.h - 8 || (!me && clear(i) < 0.24)) continue
      c.push({ i, x, y, w, h: 15, p: (me ? 1e6 : near?.has(n.id) ? 1e4 : 0) + this.sr[i] * (n.kind === 'note' ? 10 : 6) * (this.shown.has(n.id) ? 1.35 : 1) * (0.3 + clear(i)) })
    }
    const out = placeLabels(c, LABELS); this.shown = new Set(out.map(l => this.nodes[l.i].id))
    out.forEach((l, k) => {
      let d = this.labels[k]
      if (!d) { const el = document.createElement('div'); el.className = 'vt-label'; this.labelBox.appendChild(el); this.labels.push((d = { el, i: -1 })) }
      const n = this.nodes[l.i], text = this.caption(n), s = d.el.style
      if (d.el.textContent !== text) d.el.textContent = text
      const kind = n.id === focus || n.id === this.selected ? 'focus' : n.kind; if (d.el.dataset.kind !== kind) d.el.dataset.kind = kind
      s.transform = `translate3d(${(l.x - l.w / 2).toFixed(1)}px,${(l.y - 8).toFixed(1)}px,0)`; s.opacity = kind === 'focus' ? '1' : (0.25 + 0.75 * clear(l.i)).toFixed(2); s.visibility = 'visible'
    })
    for (let k = out.length; k < this.labels.length; k++) this.labels[k].el.style.visibility = 'hidden'
  }
  dispose() {
    cancelAnimationFrame(this.raf); this.raf = 0; this.onScreen = false
    this.off.forEach(f => f()); this.controls.dispose()
    for (const g of [this.quad, this.strip, this.nodeGeo, this.linkGeo, this.sparkGeo, this.dustGeo, this.ringGeo]) g.dispose()
    for (const m of [this.nodeMat, this.haloMat, this.linkMat, this.sparkMat, this.dustMat, this.ringMat]) m.dispose()
    this.scene.clear(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove(); this.labelBox.remove()
  }
}
