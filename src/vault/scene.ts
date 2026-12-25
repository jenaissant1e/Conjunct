// The Vault as a galaxy: notes are stars, every kind of note is an arm with its own colour and nebula.
// Everything is instanced: stars, glow, clouds and links are one draw call each, labels are DOM.
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { VaultGraph } from '../lib/types'
import { type GNode, type Group, groupsOf, type Label, Layout, MISSING_COLOR, neighbours, nodeSize, placeLabels, rng, TAG_COLOR } from './graph'

const FOG = `uniform vec3 uBg; uniform float uNear, uFar; float haze(float d){ return clamp((uFar-d)/(uFar-uNear),0.0,1.0); }`
const NODE_V = `attribute vec3 aPos,aColor; attribute float aSize,aLit,aHollow; uniform float uScale; varying vec2 vP; varying vec3 vC; varying float vL,vH,vD;
void main(){ vP=position.xy; vC=aColor; vL=aLit; vH=aHollow; vec4 m=modelViewMatrix*vec4(aPos,1.0); vD=-m.z; vec4 f=projectionMatrix*vec4(m.xy,min(m.z+aSize,-1.0),1.0); m.xy+=position.xy*aSize*uScale; gl_Position=projectionMatrix*m; gl_Position.z=f.z/f.w*gl_Position.w; }`   // depth of the sphere's front, so links end at its edge
const NODE_F = `${FOG} varying vec2 vP; varying vec3 vC; varying float vL,vH,vD;
void main(){ float r=length(vP), w=fwidth(r); float a=1.0-smoothstep(1.0-w*1.5,1.0,r); a*=mix(1.0,smoothstep(0.62-w,0.62+w,r),vH); if(a<0.02) discard;
 vec3 c=mix(mix(vec3(1.0),vC,0.12),vC,smoothstep(0.15,1.0,r)); c=mix(c,vC,vH);
 float f=haze(vD); c=mix(uBg,c,(0.18+0.82*f)*mix(0.14,1.0,min(vL,1.0))); gl_FragColor=vec4(c,a); }`
const HALO_V = NODE_V.replace('varying float vL,vH,vD;', 'varying float vL,vH,vD,vT; uniform float uTime;').replace('vH=aHollow;', 'vH=aHollow; float ph=fract(sin(float(gl_InstanceID)*12.9898)*43758.5453); vT=0.86+0.14*sin(uTime*(0.7+ph*1.6)+ph*6.283);')
const HALO_F = `${FOG} uniform float uGlow; varying vec2 vP; varying vec3 vC; varying float vL,vH,vD,vT;
void main(){ float r=length(vP); if(r>1.0) discard; float e=1.0-r; float g=pow(e,3.0);
 float a=g*uGlow*vT*vL*vL*(1.0-vH*0.75)*(0.2+0.8*haze(vD)); gl_FragColor=vec4(mix(vC,vec3(1.0),pow(e,8.0)*0.6)*a,a); }`
const CLOUD_V = `attribute vec3 aPos,aColor; attribute float aSize; varying vec2 vP; varying vec3 vC; varying float vS; void main(){ vP=position.xy; vC=aColor; vS=float(gl_InstanceID)*7.31; vec4 m=modelViewMatrix*vec4(aPos,1.0); m.xy+=position.xy*aSize; gl_Position=projectionMatrix*m; }`
const CLOUD_F = `uniform float uTime,uCloud; varying vec2 vP; varying vec3 vC; varying float vS;
float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); } float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){ float r=length(vP); if(r>1.0) discard; vec2 p=vP*2.1+vS; float t=uTime*0.012; float c=n(p+t)*0.55+n(p*2.3-t)*0.3+n(p*5.1+t)*0.15; float a=pow(1.0-r,1.7)*smoothstep(0.22,0.85,c)*uCloud; gl_FragColor=vec4(vC*a,a); }`
const LINK_V = `attribute vec3 aA,aB,aCa,aCb; attribute float aLit; uniform vec2 uView; uniform float uPx; varying vec3 vC; varying float vL,vD,vS;
vec3 at(float t){ vec3 d=aB-aA; vec3 u=cross(d,vec3(0.21,0.93,0.3)); float l=length(d); vec3 m=(aA+aB)*0.5+normalize(u+vec3(1e-4))*l*0.0; float k=1.0-t; return aA*k*k+m*2.0*k*t+aB*t*t; }
void main(){ float t=position.x; vec4 m=modelViewMatrix*vec4(at(t),1.0); vec4 p=projectionMatrix*m; vec4 q=projectionMatrix*modelViewMatrix*vec4(at(t+0.01),1.0);
 vec2 s=(q.xy/max(q.w,0.001)-p.xy/max(p.w,0.001))*uView; vec2 n=length(s)>1e-5?normalize(vec2(-s.y,s.x)):vec2(0.0,1.0); float w=(0.45+aLit*0.55)*uPx+0.8; p.xy+=n*position.y*w/uView*p.w;
 vC=mix(aCa,aCb,t); vL=aLit; vD=-m.z; vS=position.y; gl_Position=p; }`
const LINK_F = `${FOG} uniform float uInk; varying vec3 vC; varying float vL,vD,vS;
void main(){ float e=1.0-smoothstep(0.35,1.0,abs(vS)); float a=e*uInk*(vL<0.5?mix(0.12,1.0,vL*2.0):mix(1.0,3.0,vL*2.0-1.0))*(0.1+0.9*haze(vD)); gl_FragColor=vec4(vC,min(a,0.95)); }`
const DOT_V = `attribute float aSize; uniform float uPx; varying float vD; varying float vL; varying vec3 vC; uniform vec3 uColor; void main(){ vec4 m=modelViewMatrix*vec4(position,1.0); vD=-m.z; vL=1.0; vC=uColor; gl_PointSize=min(9.0*uPx,aSize*uPx*260.0/max(vD,1.0)); gl_Position=projectionMatrix*m; }`
const DOT_F = `${FOG} uniform float uAlpha; varying float vD; varying vec3 vC; void main(){ float r=length(gl_PointCoord-0.5)*2.0; if(r>1.0) discard; gl_FragColor=vec4(vC,(1.0-r*r)*uAlpha*(0.25+0.75*haze(vD))); }`
const RING_F = `varying vec2 vP; varying vec3 vC; varying float vL,vH,vD; void main(){ float r=length(vP), w=fwidth(r); float a=smoothstep(0.91-w,0.91+w,r)*(1.0-smoothstep(0.965-w,0.965+w,r)); if(a<0.01) discard; gl_FragColor=vec4(vC,a*vL); }`

type RGB = [number, number, number]
const rgb = (hex: string): RGB => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as RGB
/** Space is dark in every theme, so a star's colour always means the same. Also set in vault.css. */
const SPACE = rgb('#05060d'), CORE = rgb('#ffdca8'), TAG = rgb(TAG_COLOR), MISSING = rgb(MISSING_COLOR), SPARK = rgb('#ffffff'), CLOUDS = 12
const curve = (o: THREE.Vector3, p: Float32Array, a: number, b: number, t: number) => { // same curve as LINK_V
  const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2], bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2], dx = bx - ax, dy = by - ay, dz = bz - az
  const ux = dy * 0.3 - dz * 0.93, uy = dz * 0.21 - dx * 0.3, uz = dx * 0.93 - dy * 0.21, s = (Math.hypot(dx, dy, dz) * 0) / (Math.hypot(ux, uy, uz) || 1), k = 1 - t, m = 2 * k * t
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
  private nodeMat: THREE.ShaderMaterial; private haloMat: THREE.ShaderMaterial; private linkMat: THREE.ShaderMaterial; private sparkMat: THREE.ShaderMaterial; private dustMat: THREE.ShaderMaterial; private ringMat: THREE.ShaderMaterial; private cloudMat: THREE.ShaderMaterial; private cloudGeo = new THREE.InstancedBufferGeometry(); private time = { value: 0 }; private dust: THREE.Points
  private groups: Group[] = []; private of = new Map<string, Group>(); private tones = new Map<string, RGB>(); private ambient = 0
  private sparkGeo = new THREE.BufferGeometry(); private dustGeo = new THREE.BufferGeometry(); private ringGeo = new THREE.InstancedBufferGeometry(); private ring: THREE.Mesh; private sparks: THREE.Points
  private nodes: GNode[] = []; private index = new Map<string, number>(); private near = new Map<string, Set<string>>(); private pairs: [number, number][] = []; private layout: Layout | null = null
  private sizes = new Float32Array(0); private lit = new Float32Array(0); private birth = new Float32Array(0); private widths = new Float32Array(0)
  private sx = new Float32Array(0); private sy = new Float32Array(0); private sr = new Float32Array(0); private sd = new Float32Array(0)
  private labelBox = document.createElement('div'); private labels: { el: HTMLDivElement; i: number }[] = []; private shown = new Set<string>(); private measure = document.createElement('canvas').getContext('2d')!
  private hover = -1; private selected: string | null = null; private pointer: { x: number; y: number } | null = null; private down: { x: number; y: number } | null = null; private drag: { i: number; depth: number; moved: boolean } | null = null; private last = { id: '', t: 0 }
  private fly: { t: number; from: THREE.Vector3; look: THREE.Vector3; dir: THREE.Vector3; dist: number; id: string | null; to?: THREE.Vector3 } | null = null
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
    this.nodeMat = mat(NODE_V, NODE_F, { uScale: { value: 1 } }, { transparent: false, depthWrite: true, alphaToCoverage: true })
    const add2 = { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor } as const
    this.haloMat = mat(HALO_V, HALO_F, { uScale: { value: 6 }, uGlow: { value: 0.5 }, uTime: this.time }, add2)
    this.cloudMat = mat(CLOUD_V, CLOUD_F, { uTime: this.time, uCloud: { value: 0.22 } }, { ...add2, depthTest: false })
    this.linkMat = mat(LINK_V, LINK_F, { uInk: { value: 0.4 } }, { side: THREE.DoubleSide, blending: THREE.AdditiveBlending })
    this.sparkMat = mat(DOT_V, DOT_F, { uColor: { value: new THREE.Color() }, uAlpha: { value: 1 } })
    this.dustMat = mat(DOT_V, DOT_F, { uColor: { value: new THREE.Color() }, uAlpha: { value: 0.3 } })
    this.ringMat = mat(NODE_V, RING_F, { uScale: { value: 1 } }, { depthTest: false })
    const seg = 14, v: number[] = [], ix: number[] = []
    for (let i = 0; i <= seg; i++) { v.push(i / seg, -1, 0, i / seg, 1, 0); if (i < seg) { const k = i * 2; ix.push(k, k + 1, k + 2, k + 1, k + 3, k + 2) } }
    this.strip = new THREE.BufferGeometry(); this.strip.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); this.strip.setIndex(ix)
    this.nodeGeo.setAttribute('position', this.quad.getAttribute('position')); this.nodeGeo.setIndex(this.quad.index); this.ringGeo.setAttribute('position', this.quad.getAttribute('position')); this.ringGeo.setIndex(this.quad.index); this.cloudGeo.setAttribute('position', this.quad.getAttribute('position')); this.cloudGeo.setIndex(this.quad.index)
    for (const [n, s] of [['aPos', 3], ['aColor', 3], ['aSize', 1]] as const) this.cloudGeo.setAttribute(n, new THREE.InstancedBufferAttribute(new Float32Array(s * CLOUDS), s))
    this.cloudGeo.instanceCount = 0
    this.linkGeo.setAttribute('position', this.strip.getAttribute('position')); this.linkGeo.setIndex(this.strip.index)
    for (const [n, s] of [['aPos', 3], ['aColor', 3], ['aSize', 1], ['aLit', 1], ['aHollow', 1]] as const) this.ringGeo.setAttribute(n, new THREE.InstancedBufferAttribute(new Float32Array(s), s))
    this.ringGeo.instanceCount = 1
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3)); this.sparkGeo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(SPARKS).fill(1.5), 1))
    const r = rng(77), dust = new Float32Array(1800 * 3), ds = new Float32Array(1800)
    for (let i = 0; i < 1800; i++) { const u = r() * 2 - 1, a = r() * 6.283, d = 0.9 + r() * 3.4, k = Math.sqrt(1 - u * u); dust.set([d * k * Math.cos(a), d * u, d * k * Math.sin(a)], i * 3); ds[i] = r() < 0.06 ? 8 : 2 + r() * 3.4 }
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(dust, 3)); this.dustGeo.setAttribute('aSize', new THREE.BufferAttribute(ds, 1))
    const add = (o: THREE.Object3D, order: number) => { o.frustumCulled = false; o.renderOrder = order; this.scene.add(o); return o }
    this.dust = add(new THREE.Points(this.dustGeo, this.dustMat), 0) as THREE.Points; add(new THREE.Mesh(this.cloudGeo, this.cloudMat), 0); add(new THREE.Mesh(this.nodeGeo, this.nodeMat), 1); add(new THREE.Mesh(this.linkGeo, this.linkMat), 2); add(new THREE.Mesh(this.nodeGeo, this.haloMat), 3)
    this.sparks = add(new THREE.Points(this.sparkGeo, this.sparkMat), 4) as THREE.Points; this.ring = add(new THREE.Mesh(this.ringGeo, this.ringMat), 5) as THREE.Mesh; this.ring.visible = this.sparks.visible = false
    this.listen(cv)
    this.recolor(); this.resize()
  }

  private listen(cv: HTMLCanvasElement) {
    const on = <E extends Event>(t: EventTarget, n: string, f: (e: E) => void, o?: AddEventListenerOptions) => { t.addEventListener(n, f as EventListener, o); this.off.push(() => t.removeEventListener(n, f as EventListener, o)) }
    const spot = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    // Before the camera controls see it: pressing on a dot takes the dot, anywhere else turns the galaxy.
    on<PointerEvent>(this.host, 'pointerdown', e => {
      if (e.target !== cv || e.button !== 0) return
      const i = this.pick(spot(e)); this.controls.enabled = i < 0
      if (i >= 0) { this.drag = { i, depth: this.sd[i], moved: false }; cv.setPointerCapture(e.pointerId) }
    }, { capture: true })
    on<PointerEvent>(cv, 'pointermove', e => { const p = (this.pointer = spot(e)), d = this.down; if (this.drag && d && (this.drag.moved || Math.hypot(p.x - d.x, p.y - d.y) > 5)) this.pull(p); this.wake() })
    const release = () => { if (this.drag && this.layout) { this.layout.held = -1; if (this.drag.moved) this.layout.stir(0.06) } this.drag = null; this.controls.enabled = true }
    on(cv, 'pointercancel', () => { release(); this.down = null })
    on(cv, 'pointerenter', () => { this.inside = true; this.wake() }); on(cv, 'pointerleave', () => { this.inside = false; this.pointer = null; this.wake() })
    on<PointerEvent>(cv, 'pointerdown', e => { this.down = e.button === 0 ? spot(e) : null; this.touch(); this.fly = null })
    on<PointerEvent>(cv, 'pointerup', e => {
      const p = spot(e), d = this.down; this.down = null; release()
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
    this.off.push(() => ro.disconnect(), () => io.disconnect())
  }
  /** Moves the held dot to the pointer, at the distance from the eye it already had. */
  private pull(p: { x: number; y: number }) {
    const g = this.drag!, l = this.layout; if (!l || g.i >= l.count) return
    const e = this.camera.projectionMatrixInverse, near = new THREE.Vector3((p.x / this.w) * 2 - 1, 1 - (p.y / this.h) * 2, 0.5).applyMatrix4(e)
    near.multiplyScalar(-g.depth / near.z).applyMatrix4(this.camera.matrixWorld)
    near.toArray(l.pos, g.i * 3); l.held = g.i; g.moved = true; l.stir(); this.auto = false; this.renderer.domElement.style.cursor = 'grabbing'
  }
  private touch() { this.auto = false; this.touched = performance.now(); this.wake() }
  private resize() {
    this.w = Math.max(1, this.host.clientWidth); this.h = Math.max(1, this.host.clientHeight)
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio)); this.renderer.setSize(this.w, this.h)
    this.px.value = this.renderer.getPixelRatio(); this.view.value.set(this.w * this.px.value, this.h * this.px.value); this.camera.aspect = this.w / this.h
    this.project(); this.paintOnce()
  }
  private project() { this.camera.setViewOffset(this.w, this.h, this.insetNow / 2, 0, this.w, this.h); this.camera.updateProjectionMatrix() }
  private recolor() {
    const c = this.fog.uBg.value
    c.setRGB(...SPACE, THREE.LinearSRGBColorSpace); this.renderer.setClearColor(c, 1)
    ;(this.sparkMat.uniforms.uColor.value as THREE.Color).setRGB(...SPARK, THREE.LinearSRGBColorSpace); (this.dustMat.uniforms.uColor.value as THREE.Color).setRGB(...TAG, THREE.LinearSRGBColorSpace); this.dustMat.uniforms.uAlpha.value = 0.55
    ;(this.ringGeo.getAttribute('aColor') as THREE.InstancedBufferAttribute).set(SPARK).needsUpdate = true
    this.paint(); this.paintOnce()
  }
  private tone(n: GNode): RGB { return n.kind === 'tag' ? TAG : n.kind === 'missing' ? MISSING : this.tones.get(this.of.get(n.id)?.key ?? '') ?? TAG }
  /** One cloud per kind around its stars, and a warm one in the middle. */
  private clouds() {
    const p = this.layout!.pos, at = new Map(this.groups.map((g, i) => [g.key, { i, x: 0, y: 0, z: 0, n: 0, far: 0 }])), place = (n: GNode) => at.get(this.of.get(n.id)?.key ?? '')
    this.nodes.forEach((n, i) => { const c = place(n); if (c) { c.x += p[i * 3]; c.y += p[i * 3 + 1]; c.z += p[i * 3 + 2]; c.n++ } })
    for (const c of at.values()) if (c.n) { c.x /= c.n; c.y /= c.n; c.z /= c.n }
    this.nodes.forEach((n, i) => { const c = place(n); if (c) c.far += Math.hypot(p[i * 3] - c.x, p[i * 3 + 1] - c.y, p[i * 3 + 2] - c.z) / c.n })
    const get = (k: string) => this.cloudGeo.getAttribute(k) as THREE.InstancedBufferAttribute, pos = get('aPos'), col = get('aColor'), size = get('aSize')
    let k = 0
    for (const g of this.groups) { const c = at.get(g.key)!; if (!c.n || k >= CLOUDS - 1) continue; pos.setXYZ(k, c.x, c.y, c.z); col.set(this.tones.get(g.key)!, k * 3); size.setX(k++, c.far * 1.9 + 60) }
    pos.setXYZ(k, 0, 0, 0); col.set(CORE, k * 3); size.setX(k++, this.radius * 0.7)
    this.cloudGeo.instanceCount = this.nodes.length ? k : 0; pos.needsUpdate = col.needsUpdate = size.needsUpdate = true
  }
  /** Flies to one kind of note. */
  visit(key: string) {
    const own = this.nodes.map((n, i) => (this.of.get(n.id)?.key === key ? i : -1)).filter(i => i >= 0), p = this.layout?.pos
    if (!own.length || !p) return
    const c = new THREE.Vector3(); for (const i of own) c.add(new THREE.Vector3().fromArray(p, i * 3)); c.divideScalar(own.length)
    const far = Math.max(...own.map(i => c.distanceTo(new THREE.Vector3().fromArray(p, i * 3))))
    this.selected = null; this.touched = performance.now(); this.auto = false
    this.go(null, this.camera.position.clone().sub(this.controls.target).normalize(), Math.max(120, far * 2.9), true, c)
  }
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
    const once = new Set<number>()
    this.pairs = g.links.flatMap(l => { const a = this.index.get(l.source), b = this.index.get(l.target); if (a === undefined || b === undefined || a === b) return []; const k = Math.min(a, b) * g.nodes.length + Math.max(a, b); if (once.has(k)) return []; once.add(k); return [[a, b] as [number, number]] }) // one line, also when both notes link to each other
    const kinds = groupsOf(g); this.groups = kinds.list; this.of = kinds.of; this.tones = new Map(kinds.list.map(x => [x.key, rgb(x.color)]))
    const arm = new Map(kinds.list.map((x, i) => [x.key, i]))
    this.layout = new Layout(g.nodes, g.links, old.size ? old : undefined, id => arm.get(this.of.get(id)?.key ?? '') ?? -1, kinds.list.length)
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
    this.clouds()
  }
  private fit() { return (this.radius * 1.24) / Math.tan((this.camera.fov * Math.PI) / 360) / Math.min(1, this.w / this.h) }
  /** Shows the whole graph. */
  frame(animate = true) {
    if (this.layout) this.radius = this.layout.radius()
    this.auto = true
    const dist = this.fit(), dir = animate ? this.camera.position.clone().sub(this.controls.target).normalize() : new THREE.Vector3(0.34, 0.66, 0.78).normalize()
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
  private go(id: string | null, dir: THREE.Vector3, dist: number, animate: boolean, to?: THREE.Vector3) {
    this.fly = { t: animate && !this.reduced ? 0 : 1, from: this.camera.position.clone(), look: this.controls.target.clone(), dir, dist, id, to }
    if (this.fly.t === 1) this.move(0)
    this.dirty = 2; this.wake()
  }
  private move(dt: number) {
    const f = this.fly!; f.t = Math.min(1, f.t + dt / 950)
    const k = f.t < 0.5 ? 4 * f.t ** 3 : 1 - Math.pow(-2 * f.t + 2, 3) / 2, to = f.to?.clone() ?? new THREE.Vector3(), i = f.id ? this.index.get(f.id) : undefined
    if (i !== undefined) to.fromArray(this.layout!.pos, i * 3)
    this.controls.target.lerpVectors(f.look, to, k); this.camera.position.lerpVectors(f.from, to.clone().addScaledVector(f.dir, f.dist), k)
    if (f.t >= 1) this.fly = null
  }
  private pick(p: { x: number; y: number }) {
    let best = -1, bs = Infinity
    for (let i = 0; i < this.nodes.length; i++) { if (this.sd[i] <= 0) continue; const d = Math.hypot(this.sx[i] - p.x, this.sy[i] - p.y), r = Math.max(13, this.sr[i] + 7); if (d > r) continue; const s = d / r + this.sd[i] / 5000; if (s < bs) { bs = s; best = i } }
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
    this.controls.autoRotate = !this.reduced && !this.selected && this.hover < 0 && !this.down && t - this.touched > 6000
    if (this.controls.update(dt / 1000)) busy = true
    const h = this.drag ? this.drag.i : this.pointer && !this.down ? this.pick(this.pointer) : -1
    if (h !== this.hover) { this.hover = h; busy = true; this.renderer.domElement.style.cursor = h < 0 ? '' : 'pointer' }
    if (this.glow(dt)) busy = true
    if (this.flow()) busy = true
    // Twinkling and drifting clouds: 30 pictures a second are plenty when nothing else moves.
    if (!this.reduced) { this.time.value = this.clock / 1000; this.ambient += dt; if (this.ambient > 32) { this.ambient = 0; busy = true } }
    if (busy) {
      const d = this.camera.position.distanceTo(this.controls.target)
      this.fog.uNear.value = Math.max(1, d - this.radius * 0.75); this.fog.uFar.value = d + this.radius * 1.55
      this.dust.scale.setScalar(this.radius)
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
      if (this.sd[i] <= 0 || this.clock - this.birth[i] < 300 || (focus && !me && !near?.has(n.id)) || (!focus && this.sr[i] < 1.4)) continue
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
    for (const g of [this.quad, this.strip, this.nodeGeo, this.linkGeo, this.sparkGeo, this.dustGeo, this.ringGeo, this.cloudGeo]) g.dispose()
    for (const m of [this.nodeMat, this.haloMat, this.linkMat, this.sparkMat, this.dustMat, this.ringMat, this.cloudMat]) m.dispose()
    this.scene.clear(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove(); this.labelBox.remove()
  }
}
