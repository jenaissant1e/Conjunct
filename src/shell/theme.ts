import { BRAND } from '../lib/brand'
import type { Appearance, Brand, Settings } from '../lib/types'
type Theme = Settings['theme']
export const DEFAULT_APPEARANCE: Appearance = { accent: 'company', followSystem: false, density: 'comfortable', uiFont: 'geist', codeFont: 'geist-mono', codeFontSize: 13, chatWidth: 'normal', corners: 'soft', depth: true, background: null, backgroundDim: 70 }
/** Older settings files may lack the field, or parts of it. */
export const appearanceOf = (s: Settings | null | undefined): Appearance => ({ ...DEFAULT_APPEARANCE, ...s?.appearance })

/* ---------- colour maths ---------- */
/** Must match tokens.css: outer frame, panel, raised surface and the faintest text of each theme. */
const T: Record<Theme, { bg0: string; bg1: string; raised: string; faint: string }> = {
  midnight: { bg0: '#0b0b0c', bg1: '#131314', raised: '#1b1b1d', faint: '#8f8f97' }, graphite: { bg0: '#1c1d1f', bg1: '#242527', raised: '#2d2f32', faint: '#a9abb0' }, daylight: { bg0: '#ececee', bg1: '#f8f8f9', raised: '#ffffff', faint: '#62626b' },
}
type RGB = number[]
const rgb = (h: string): RGB => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const hex = (c: RGB) => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')
const lum = (c: RGB) => { const [r, g, b] = c.map(v => { const s = v / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4 }); return .2126 * r + .7152 * g + .0722 * b }
const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05) }
export const contrast = (a: string, b: string) => ratio(rgb(a), rgb(b))
const over = (top: RGB, a: number, under: RGB) => top.map((v, i) => v * a + under[i] * (1 - a))
export const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s)
/** A colour adjusted until it reads at 4.5:1 on raised surfaces of the theme, plus the ink to put on top of it. */
export function accentFor(base: string, theme: Theme) {
  if (!isHex(base)) base = '#5b8dff'
  const c = rgb(base), on = T[theme].raised, to = theme === 'daylight' ? 0 : 255, grey = Math.max(...c) - Math.min(...c) < 24
  let accent = theme === 'daylight' && grey ? '#34353a' : base
  for (let t = .05; contrast(accent, on) < 4.5 && t <= 1.01; t += .05) accent = hex(c.map(v => v + (to - v) * t))
  return { accent, ink: contrast(accent, '#0b0b0c') >= contrast(accent, '#ffffff') ? '#0b0b0c' : '#ffffff' }
}
/** How much of the panel colour covers the background picture inside the main panel. */
const SHEET = .62
/** Lowest dimming (0..100) at which the faintest text still reads at 4.5:1 over the hardest spot of the picture. */
export function neededDim(theme: Theme, extremes: { light: RGB; dark: RGB }) {
  const t = T[theme], faint = rgb(t.faint)
  for (let d = 0; d < 100; d++) if ([extremes.light, extremes.dark].every(px => { const frame = over(rgb(t.bg0), d / 100, px); return ratio(faint, frame) >= 4.5 && ratio(faint, over(rgb(t.bg1), SHEET, frame)) >= 4.5 })) return d
  return 100
}
async function extremesOf(url: string) {
  const i = new Image(); i.src = url; await i.decode()
  const c = document.createElement('canvas'), n = 64; c.width = c.height = n
  const g = c.getContext('2d', { willReadFrequently: true }); if (!g) return { light: [255, 255, 255], dark: [0, 0, 0] }
  g.drawImage(i, 0, 0, n, n)
  const d = g.getImageData(0, 0, n, n).data; let light: RGB = [0, 0, 0], dark: RGB = [255, 255, 255], hi = -1, lo = 2
  for (let p = 0; p < d.length; p += 4) { const px = [d[p], d[p + 1], d[p + 2]], l = lum(px); if (l > hi) { hi = l; light = px } if (l < lo) { lo = l; dark = px } }
  return { light, dark }
}

/* ---------- applying it ---------- */
const root = document.documentElement, KEY = 'vc.look'
interface Look { theme: Theme; motion: Settings['motion']; fontSize: number; brand: Brand; a: Appearance }
let look: Look = { theme: 'midnight', motion: 'full', fontSize: 14, brand: 'gemini', a: DEFAULT_APPEARANCE }
let extremes: { url: string; v: { light: RGB; dark: RGB } } | null = null
const reducedByOs = matchMedia('(prefers-reduced-motion: reduce)'), osLight = matchMedia('(prefers-color-scheme: light)')
export const isReduced = () => look.motion === 'reduced' || reducedByOs.matches
export const themeOf = (theme: Theme, follow: boolean): Theme => (!follow ? theme : osLight.matches ? 'daylight' : theme === 'daylight' ? 'midnight' : theme)
const FONT_UI = { geist: '', system: "'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif" }
const FONT_CODE = { 'geist-mono': "'Geist Mono Variable', Consolas, monospace", cascadia: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace", consolas: 'Consolas, monospace' }
const put = (k: string, v: string) => (v ? root.style.setProperty(k, v) : root.style.removeProperty(k))
function paint() {
  const { a } = look, theme = themeOf(look.theme, a.followSystem), d = root.dataset
  d.theme = theme; d.motion = isReduced() ? 'reduced' : 'full'; d.density = a.density; d.corners = a.corners; d.depth = a.depth ? 'on' : 'off'; d.chat = a.chatWidth
  put('--fs', `${look.fontSize}px`); put('--fs-code', `${a.codeFontSize}px`); put('--font-ui', FONT_UI[a.uiFont] ?? ''); put('--font-mono', FONT_CODE[a.codeFont] ?? '')
  const c = accentFor(a.accent === 'company' ? BRAND[look.brand]?.accent ?? '' : a.accent, theme); put('--accent', c.accent); put('--accent-ink', c.ink)
  if (a.background) { d.picture = 'on'; put('--dim', String(dimFor(a.backgroundDim) / 100)); put('--sheet', `${SHEET * 100}%`) } else { delete d.picture; put('--dim', ''); put('--sheet', '') }
}
/** The dimming really used: never below what keeps text readable. Until the picture has been measured it stays fully covered. */
export const dimFor = (wanted: number) => (extremes && extremes.url === look.a.background ? Math.max(wanted, neededDim(themeOf(look.theme, look.a.followSystem), extremes.v)) : 100)
const heard = new Set<() => void>(); export const onLook = (f: () => void) => { heard.add(f); return () => { heard.delete(f) } }
const repaint = () => { paint(); heard.forEach(f => f()) }
reducedByOs.addEventListener('change', repaint); osLight.addEventListener('change', repaint)
export function setLook(p: Partial<Look>) {
  const next = { ...look, ...p }, was = themeOf(look.theme, look.a.followSystem), swap = themeOf(next.theme, next.a.followSystem) !== was && root.dataset.theme === was && !document.getElementById('boot')
  look = next
  try { localStorage.setItem(KEY, JSON.stringify({ ...look, a: { ...look.a, background: null } })) } catch { /* storage full: only costs a flash of the default look next time */ }
  const url = look.a.background
  if (url && extremes?.url !== url) void extremesOf(url).catch(() => ({ light: [255, 255, 255], dark: [0, 0, 0] })).then(v => { extremes = { url, v }; if (look.a.background === url) repaint() })
  if (swap && !isReduced() && document.startViewTransition) document.startViewTransition(repaint)
  else repaint()
}
/** Last used look, applied before the first paint so the window never flashes another theme. */
export function restoreLook() {
  try { const l = JSON.parse(localStorage.getItem(KEY) ?? '{}'); look = { ...look, ...l, a: { ...DEFAULT_APPEARANCE, ...l.a } } } catch { /* unreadable: use the defaults */ }
  if (!(look.theme in T)) look.theme = 'midnight'
  paint()
}

/** Fits a picture to 1920 px and under 600 KB, as a JPEG data URL. */
export async function shrinkPicture(file: Blob): Promise<string> {
  const bad = 'That file is not a picture this app can open. Use a JPG, PNG or WebP.'
  const bmp = await createImageBitmap(file).catch(() => { throw new Error(bad) })
  for (let side = 1920; side >= 640; side = Math.round(side * .8)) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k))
    const g = c.getContext('2d'); if (!g) throw new Error(bad)
    g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height)
    for (const q of [.86, .74, .6]) { const u = c.toDataURL('image/jpeg', q); if (u.length * .75 < 600_000) { bmp.close(); return u } }
  }
  bmp.close(); throw new Error('That picture is too detailed to store. Try a smaller one.')
}
