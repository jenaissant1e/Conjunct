// Everything an AI writes is untrusted. Markdown -> HTML -> DOMPurify allow-list -> our own touches, all in an inert document.
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import hljs from 'highlight.js/lib/common'
import { parsePath, safeUrl } from './logic/markdown'

const md = new Marked({ gfm: true })
const TAGS = 'a b blockquote br caption code dd del details dl dt em h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre s samp small span strong sub summary sup table tbody td tfoot th thead tr u ul var'.split(' ')
const ATTR = ['href', 'title', 'src', 'alt', 'class', 'align', 'start', 'type', 'checked', 'colspan', 'rowspan', 'open']
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
export { esc as escapeHtml }

const ALIAS: Record<string, string> = { jsx: 'javascript', tsx: 'typescript', vue: 'xml', svelte: 'xml', ps1: 'shell', powershell: 'shell', luau: 'lua', jsonc: 'json', json5: 'json', toml: 'ini', dockerfile: 'bash', text: '', txt: '', plaintext: '' }
export function highlight(code: string, lang: string): string {
  const l = ALIAS[lang] ?? lang
  if (!l || code.length > 200_000 || !hljs.getLanguage(l)) return esc(code)
  try { return hljs.highlight(code, { language: l, ignoreIllegals: true }).value } catch { return esc(code) }
}

export function renderMarkdown(src: string, paths: boolean): string {
  const clean = DOMPurify.sanitize(md.parse(src, { async: false }), { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ATTR, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false })
  // DOMParser documents never load pictures or run anything.
  const doc = new DOMParser().parseFromString(clean, 'text/html'), all = (q: string) => [...doc.body.querySelectorAll<HTMLElement>(q)]
  for (const el of all('[class]')) if (!/^language-[\w+#-]+$/.test(el.className)) el.removeAttribute('class')
  for (const el of all('img')) {
    const src = el.getAttribute('src') ?? '', alt = el.getAttribute('alt') ?? ''
    if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(src)) { el.className = 'ch-md-pic'; continue }
    const url = safeUrl(src), b = doc.createElement(url ? 'button' : 'span')
    b.className = 'ch-md-img'
    if (url) { b.setAttribute('type', 'button'); b.dataset.img = url; b.dataset.alt = alt; b.title = url; b.textContent = `Show picture from ${new URL(url).host}${alt ? `: ${alt}` : ''}` } else b.textContent = alt || 'Picture'
    // A button inside a link would be invalid and ambiguous.
    const link = el.closest('a'); if (link) link.replaceWith(b); else el.replaceWith(b)
  }
  for (const el of all('a')) {
    const href = el.getAttribute('href') ?? '', url = safeUrl(href)
    if (url) { el.setAttribute('href', url); el.title = url; el.setAttribute('rel', 'noopener noreferrer'); continue }
    el.removeAttribute('href')
    let rel = href; try { rel = decodeURI(href) } catch { /* keep as written */ }
    if (paths && parsePath(rel)) mark(el, rel)
  }
  for (const el of all('input')) { if (el.getAttribute('type') !== 'checkbox') el.remove(); else { el.setAttribute('disabled', ''); el.className = 'ch-md-check'; el.closest('li')?.classList.add('ch-md-task') } }
  for (const el of all('pre > code')) { const lang = /language-([\w+#-]+)/.exec(el.className)?.[1]?.toLowerCase() ?? ''; el.innerHTML = highlight(el.textContent ?? '', lang); el.parentElement!.className = 'ch-md-pre' }
  if (paths) for (const el of all('code')) if (!el.closest('pre,a') && parsePath(el.textContent ?? '')) mark(el, el.textContent!)
  for (const el of all('table')) { const w = doc.createElement('div'); w.className = 'ch-md-table'; el.replaceWith(w); w.append(el) }
  return doc.body.innerHTML
}
const mark = (el: HTMLElement, path: string) => { el.dataset.path = path; el.classList.add('ch-md-path'); el.tabIndex = 0; el.setAttribute('role', 'link'); el.title = 'Open file' }
