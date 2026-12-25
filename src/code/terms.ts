// Terminal sessions. They live outside React, so closing the panel or changing view never stops a running command.
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import * as L from './lib'
import { guard, openTab, useTerms, useWs } from './ws'

export { useTerms }
interface Live { id: string | null; term: Terminal; fit: FitAddon; el: HTMLDivElement; tail: string; queue: string; cols: number; rows: number; closed: boolean; preview: boolean }
const live = new Map<number, Live>(), byId = new Map<string, number>()
let seq = 0, early: Record<string, { data: string; exit?: number }> = {}, opening = 0

/* ---------- colours: xterm needs plain values, so tokens are resolved through a canvas ---------- */
const probe = document.createElement('span'), pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
function colour(css: string): string {
  probe.style.color = ''; probe.style.color = css
  pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = getComputedStyle(probe).color; pen.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data
  return '#' + [r, g, b, a].map(n => n.toString(16).padStart(2, '0')).join('')
}
function theme(): ITheme {
  probe.style.display = 'none'; probe.style.transition = 'none'; document.body.append(probe)
  const v = (n: string) => colour(`var(--${n})`), up = (n: string) => colour(`color-mix(in oklab, var(--${n}) 78%, var(--text-1))`)
  const t: ITheme = {
    background: v('bg-1'), foreground: v('text-1'), cursor: v('text-1'), cursorAccent: v('bg-1'), selectionBackground: colour('color-mix(in oklab, var(--text-1) 24%, transparent)'),
    black: v('bg-3'), red: v('bad'), green: v('ok'), yellow: v('warn'), blue: v('syn-fn'), magenta: v('syn-key'), cyan: v('syn-type'), white: v('text-2'),
    brightBlack: v('text-3'), brightRed: up('bad'), brightGreen: up('ok'), brightYellow: up('warn'), brightBlue: up('syn-fn'), brightMagenta: up('syn-key'), brightCyan: up('syn-type'), brightWhite: v('text-1'),
  }
  probe.remove(); return t
}
const font = () => { const c = getComputedStyle(document.documentElement); return { fontFamily: c.getPropertyValue('--font-mono').trim(), fontSize: Math.max(11, parseFloat(c.getPropertyValue('--fs-code')) || 13) } }
new MutationObserver(() => { if (!live.size) return; const th = theme(), f = font(); for (const l of live.values()) { l.term.options.theme = th; Object.assign(l.term.options, f) } }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] })

/* ---------- data ---------- */
function feed(key: number, data?: string, exit?: number) {
  const l = live.get(key); if (!l) return
  if (data) {
    l.term.write(data)
    l.tail = (l.tail + data).slice(-2000)
    if (data.includes('\n') || /:\d{2,5}/.test(l.tail.slice(-80))) {
      const found = L.localUrls(l.tail), have = useWs.getState().urls, fresh = found.filter(u => !have.includes(u))
      if (fresh.length) useWs.setState({ urls: [...have, ...fresh].slice(-8) })
      if (found.length && l.preview) { l.preview = false; if (useStore.getState().activeFile === L.TERMINAL) openPreview(found[found.length - 1]) }
    }
  }
  if (exit !== undefined) {
    if (l.id) byId.delete(l.id); l.id = null
    l.term.write(`\r\n\x1b[90mThis terminal has ended${exit ? ` (code ${exit})` : ''}.\x1b[0m\r\n`); l.term.options.disableStdin = true
    useTerms.setState(s => ({ list: s.list.map(t => (t.key === key ? { ...t, exited: exit } : t)) }))
  }
}
void events.pty(e => {
  const key = byId.get(e.id)
  if (key !== undefined) return feed(key, e.data, e.exit)
  if (opening) { const x = (early[e.id] ??= { data: '' }); x.data += e.data ?? ''; if (e.exit !== undefined) x.exit = e.exit }   // output that beats ptyOpen's answer
})

const copy = (t: Terminal) => { const s = t.getSelection(); if (!s) return false; void navigator.clipboard.writeText(s); t.clearSelection(); return true }
export async function openTerminal(cwd: string, run?: string, preview = false) {
  const key = ++seq, term = new Terminal({ ...font(), theme: theme(), cursorBlink: true, scrollback: 5000, allowProposedApi: false, lineHeight: 1.2 }), fit = new FitAddon()
  term.loadAddon(fit)
  const el = document.createElement('div'); el.className = 'cd-term'
  const l: Live = { id: null, term, fit, el, tail: '', queue: run ? run + '\r' : '', cols: 80, rows: 24, closed: false, preview }
  live.set(key, l)
  const used = new Set(useTerms.getState().list.map(t => t.name)); let n = 1; while (used.has(`Terminal ${n}`)) n++
  useTerms.setState(s => ({ list: [...s.list, { key, name: `Terminal ${n}`, cwd, exited: null }], active: key }))
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true
    const k = e.key.toLowerCase()
    if (k === 'c' && (e.shiftKey || term.hasSelection())) { if (copy(term)) e.preventDefault(); return false }
    if (k === 'v') return false                                   // let the browser paste; xterm receives the paste event
    if (e.code === 'Backquote' || (e.shiftKey && 'fdb'.includes(k)) || k === ',' || k === ';') return false   // app shortcuts keep working here
    return true
  })
  term.onData(d => { if (l.id) void api.ptyWrite(l.id, d).catch(() => {}); else if (!l.closed && opening) l.queue += d })
  term.registerLinkProvider({ provideLinks: (y, cb) => {
    const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '', out = []
    for (const m of text.matchAll(/http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}[^\s"'<>)]*/g)) out.push({ range: { start: { x: m.index + 1, y }, end: { x: m.index + m[0].length, y } }, text: m[0], activate: () => openPreview(m[0]) })
    cb(out)
  } })
  opening++
  try {
    await new Promise(r => requestAnimationFrame(r)); fitNow(key)  // the panel attaches it first, so the shell starts at the right size
    const id = await api.ptyOpen(L.win(cwd), l.cols, l.rows)
    if (l.closed) return void api.ptyClose(id).catch(() => {})
    l.id = id; byId.set(id, key)
    const e = early[id]; delete early[id]; if (e) feed(key, e.data, e.exit)
    if (l.queue && l.id) { const q = l.queue; l.queue = ''; void api.ptyWrite(id, q).catch(() => {}) }
    fitNow(key, true)
  } catch (e) { term.write(`\x1b[31m${e instanceof Error ? e.message : String(e)}\x1b[0m\r\n`); useTerms.setState(s => ({ list: s.list.map(t => (t.key === key ? { ...t, exited: -1 } : t)) })) }
  finally { if (!--opening) early = {} }
}
/** Types a command into a fresh terminal the user can watch, and shows its page once it prints an address. */
export const runForPreview = (cwd: string, cmd: string) => openTerminal(cwd, cmd, true)
export function closeTerminal(key: number) {
  const l = live.get(key); if (l) { l.closed = true; if (l.id) { byId.delete(l.id); void guard(() => api.ptyClose(l.id!)) } l.term.dispose(); l.el.remove(); live.delete(key) }
  useTerms.setState(s => { const i = s.list.findIndex(t => t.key === key), list = s.list.filter(t => t.key !== key); return { list, active: s.active === key ? list[Math.min(i, list.length - 1)]?.key ?? null : s.active } })
}
function fitNow(key: number, force = false) {
  const l = live.get(key); if (!l || !l.el.isConnected || !l.el.clientWidth || !l.el.clientHeight) return
  if (!l.term.element) l.term.open(l.el)
  l.fit.fit()
  if (force || l.term.cols !== l.cols || l.term.rows !== l.rows) { l.cols = l.term.cols; l.rows = l.term.rows; if (l.id) void api.ptyResize(l.id, l.cols, l.rows).catch(() => {}) }
}
/** Shows one terminal inside `host` until the returned function runs. */
export function attach(key: number, host: HTMLElement): () => void {
  const l = live.get(key); if (!l) return () => {}
  host.append(l.el); fitNow(key)
  let raf = 0
  const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => fitNow(key)) }); ro.observe(host)
  if (!l.term.options.disableStdin) l.term.focus()
  return () => { cancelAnimationFrame(raf); ro.disconnect(); if (l.el.parentElement === host) l.el.remove() }
}
export function openPreview(url: string) { const u = L.previewUrl(url); if ('url' in u) { useWs.setState({ previewUrl: u.url }); openTab(L.PREVIEW) } }
