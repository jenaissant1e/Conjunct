import { useEffect, useMemo, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import type { Artifact } from '../lib/types'
import { Spinner } from '../ui'
import { Markdown } from './Markdown'

/** Rules for generated pages: their own scripts and styles run, nothing goes to or comes from the network. Mirrored by the preview protocol in Rust. */
export const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; form-action 'none'; base-uri 'none'"
/* In the app an inline page would inherit the app's own CSP, which blocks every inline script. So the page is served by a separate
   protocol with PAGE_CSP and `sandbox allow-scripts`: opaque origin, no app access. In a plain browser srcdoc does the same job. */
export const previewUrl = (a: Artifact) => `http://vcpreview.localhost/${encodeURIComponent(a.id)}/${a.version}`
export function externalHosts(html: string): string[] {
  const hosts = [...html.matchAll(/(?:src|href)\s*=\s*["'](?:https?:)?\/\/([^/"'\s>]+)[^"']*["']|@import[^;]*?https?:\/\/([^/"')\s]+)|url\(\s*["']?https?:\/\/([^/"')\s]+)/gi)]
    .filter(m => !/^<a\s/i.test(html.slice(html.lastIndexOf('<', m.index), m.index))).map(m => m[1] ?? m[2] ?? m[3])
  return [...new Set(hosts)]
}
const withCsp = (html: string) => { const meta = `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`; return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + meta) : /<html[^>]*>/i.test(html) ? html.replace(/<html[^>]*>/i, m => `${m}<head>${meta}</head>`) : `<!doctype html><head>${meta}</head>${html}` }

function Page({ a }: { a: Artifact }) {
  const hosts = useMemo(() => externalHosts(a.content), [a.content]), app = isTauri()
  return <>
    {hosts.length > 0 && <p className="ch-preview-note">Previews stay offline, so parts loaded from {hosts.slice(0, 3).join(', ')}{hosts.length > 3 ? ' and others' : ''} are missing. Save the page and open it in your browser to see all of it.</p>}
    <iframe key={`${a.id}:${a.version}`} className="ch-frame" title={a.title} sandbox="allow-scripts" referrerPolicy="no-referrer" {...(app ? { src: previewUrl(a) } : { srcDoc: withCsp(a.content) })} />
  </>
}
/** An <img> never runs scripts or loads anything, whatever the SVG contains. */
const svgUrl = (s: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(/<svg[^>]*\sxmlns\s*=/i.test(s) ? s : s.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"'))}`
function Picture({ svg, title }: { svg: string; title: string }) {
  const [bad, setBad] = useState(false); useEffect(() => setBad(false), [svg])
  return bad ? <p className="ch-preview-note">This drawing is not valid, so it cannot be shown. The Code tab has its source.</p> : <div className="ch-stage"><img src={svgUrl(svg)} alt={title} onError={() => setBad(true)} /></div>
}

// Found at build time only when the package is installed; otherwise this map is empty and diagrams open as code.
const mermaidFiles = import.meta.glob<{ default: { initialize(o: object): void; render(id: string, code: string): Promise<{ svg: string }> } }>('/node_modules/mermaid/dist/mermaid.core.mjs')
const loadMermaid = Object.values(mermaidFiles)[0]
let seq = 0
function Diagram({ a }: { a: Artifact }) {
  const [svg, setSvg] = useState(''), [error, setError] = useState('')
  useEffect(() => {
    let on = true; setError('')
    void (async () => {
      try {
        const m = (await loadMermaid()).default, css = getComputedStyle(document.documentElement), v = (n: string) => css.getPropertyValue(n).trim()
        m.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false }, theme: 'base', fontFamily: 'Segoe UI, sans-serif', suppressErrorRendering: true,
          themeVariables: { darkMode: document.documentElement.dataset.theme !== 'daylight', background: v('--bg-1'), primaryColor: v('--bg-3'), primaryTextColor: v('--text-1'), primaryBorderColor: v('--text-3'), lineColor: v('--text-2'), textColor: v('--text-1') } })
        const r = await m.render(`ch-mmd-${++seq}`, a.content); if (on) setSvg(r.svg)
      } catch (e) { if (on) setError(e instanceof Error ? e.message.split('\n')[0] : String(e)) }
    })()
    return () => { on = false }
  }, [a.content])
  if (error) return <p className="ch-preview-note">This diagram has a mistake in it: {error}</p>
  return svg ? <Picture svg={svg} title={a.title} /> : <div className="ch-center"><Spinner label="Drawing" /></div>
}
export const canPreview = (a: Artifact) => a.kind === 'html' || a.kind === 'svg' || a.kind === 'markdown' || (a.kind === 'mermaid' && !!loadMermaid)
export default function ArtifactPreview({ a }: { a: Artifact }) {
  if (a.kind === 'html') return <Page a={a} />
  if (a.kind === 'svg') return <Picture svg={a.content} title={a.title} />
  if (a.kind === 'mermaid') return <Diagram a={a} />
  return <div className="ch-paper"><Markdown text={a.content} /></div>
}
