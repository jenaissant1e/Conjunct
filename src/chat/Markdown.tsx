import { memo, useMemo, useRef, useState } from 'react'
import { AppWindow, Check, Copy, PanelRight, WrapText } from 'lucide-react'
import { useStore } from '../lib/store'
import type { Artifact } from '../lib/types'
import { cx, IconButton } from '../ui'
import { openArtifact, openLink, projectFiles, rootOf } from './local'
import { PREVIEW_LANG } from './logic/preview'
import { parseQuestions, QUESTIONS_LANG } from './logic/questions'
import { showPage } from './preview'
import { heal, parsePath, resolvePath, Splitter } from './logic/markdown'
import { escapeHtml, highlight, renderMarkdown } from './sanitize'

const Html = memo(function Html({ raw, defs, paths }: { raw: string; defs: string; paths: boolean }) {
  const html = useMemo(() => renderMarkdown(defs ? `${defs}\n\n${raw}` : raw, paths), [raw, defs, paths])
  return <div className="ch-md-block" dangerouslySetInnerHTML={{ __html: html }} />
})

/** While code streams in, colouring is redone at most every few frames (less often for long files); new text shows at once, uncoloured. */
function useHighlight(code: string, lang: string, live: boolean) {
  const c = useRef({ code: '', lang: '', html: '', at: 0, cost: 0 })
  const now = performance.now(), k = c.current
  if (k.lang === lang && k.code === code && k.html) return k.html
  if (live && k.lang === lang && k.code && code.startsWith(k.code) && now - k.at < Math.max(90, k.cost * 12)) return k.html + escapeHtml(code.slice(k.code.length))
  const html = highlight(code, lang)
  c.current = { code, lang, html, at: now, cost: performance.now() - now }
  return html
}
export const CodeBlock = memo(function CodeBlock({ code, lang, live = false, artifact }: { code: string; lang: string; live?: boolean; artifact?: Artifact }) {
  const html = useHighlight(code, lang, live), [wrap, setWrap] = useState(false), [ok, setOk] = useState(false)
  const copy = async () => { if (await useStore.getState().guard(async () => { await navigator.clipboard.writeText(code); return true })) { setOk(true); setTimeout(() => setOk(false), 1400) } }
  return (
    <div className="ch-code">
      <div className="ch-code-bar">
        <span className="ch-code-lang">{lang || 'text'}</span>
        {artifact && <button type="button" className="ch-code-btn" onClick={() => openArtifact(artifact.id)}><PanelRight size={13} />Open as artifact</button>}
        <IconButton size="s" label={wrap ? 'Do not wrap lines' : 'Wrap lines'} active={wrap} onClick={() => setWrap(!wrap)}><WrapText size={14} /></IconButton>
        <button type="button" className="ch-code-btn" onClick={copy}>{ok ? <Check size={13} /> : <Copy size={13} />}<span aria-live="polite">{ok ? 'Copied' : 'Copy'}</span></button>
      </div>
      <pre className={cx(wrap && 'is-wrap')} tabIndex={0} aria-label={`${lang || 'text'} code`}><code dangerouslySetInnerHTML={{ __html: html }} /></pre>
    </div>
  )
})

/** The questions stay readable in the chat after they were answered. */
function Asked({ code, live }: { code: string; live: boolean }) {
  const q = live ? null : parseQuestions(code)
  if (!q) return live ? <p className="ch-dim">Preparing a question</p> : <CodeBlock code={code} lang="json" />
  return <ul className="ch-asked">{q.map((x, i) => <li key={i}><b>{x.question}</b>{x.options.length > 0 && <span>{x.options.map(o => o.label).join(' · ')}</span>}</li>)}</ul>
}

/** A page the AI made, as a button instead of a code block. */
function PageButton({ target }: { target: string }) {
  const id = useStore(s => s.session?.id)
  return <button type="button" className="ch-page" disabled={!id || !target} onClick={() => id && void showPage(id, target, true)}><AppWindow size={16} aria-hidden /><span><b>Open preview</b><small>{target || 'Getting the page ready'}</small></span></button>
}

async function openPath(raw: string) {
  const st = useStore.getState(), p = parsePath(raw), root = rootOf(st.session, st.project); if (!p || !root) return
  await st.guard(async () => {
    const abs = resolvePath(p.path, root, await projectFiles(root))
    if (abs) st.openFile(abs, p.line); else st.toast(`${p.path} is not in this project.`)
  })
}
/** Swaps a placeholder for the real picture, only after a click. If the picture cannot load here, the next click opens it in the browser. */
function showPicture(b: HTMLElement) {
  const url = b.dataset.img!; if (b.dataset.failed) return openLink(url)
  const img = document.createElement('img')
  img.className = 'ch-md-pic'; img.alt = b.dataset.alt ?? ''; img.referrerPolicy = 'no-referrer'
  img.onload = () => b.replaceWith(img)
  img.onerror = () => { b.dataset.failed = '1'; b.textContent = `Open picture from ${new URL(url).host} in your browser` }
  b.textContent = 'Loading picture'; img.src = url
}
function act(e: React.MouseEvent | React.KeyboardEvent) {
  const t = e.target as HTMLElement
  const path = t.closest<HTMLElement>('[data-path]'); if (path) { e.preventDefault(); void openPath(path.dataset.path!); return }
  if (e.type === 'keydown') return                          // real links and buttons turn Enter into a click themselves
  const img = t.closest<HTMLElement>('[data-img]'); if (img) return showPicture(img)
  const a = t.closest<HTMLAnchorElement>('a[href]'); if (a) { e.preventDefault(); openLink(a.href, e.ctrlKey) }
}

export const Markdown = memo(function Markdown({ text, live = false, artifacts }: { text: string; live?: boolean; artifacts?: Artifact[] }) {
  const sp = useRef<Splitter>(null); sp.current ??= new Splitter()
  const { blocks, defs } = sp.current.split(text), paths = useStore(s => s.space === 'code')
  return (
    <div className="ch-md selectable" onClick={act} onAuxClick={act} onKeyDown={e => { if (e.key === 'Enter') act(e) }}>
      {blocks.map((b, i) => {
        const tail = live && i === blocks.length - 1
        if (b.type === 'code' && b.lang === PREVIEW_LANG) return <PageButton key={i} target={tail && b.open ? '' : b.code.trim().split('\n')[0]} />
        if (b.type === 'code' && b.lang === QUESTIONS_LANG) return <Asked key={i} code={b.code} live={tail && b.open} />
        return b.type === 'code'
          ? <CodeBlock key={i} code={b.code} lang={b.lang} live={tail && b.open} artifact={tail ? undefined : artifacts?.find(a => a.content.trim() === b.code.trim())} />
          : <Html key={i} raw={tail ? heal(b.raw) : b.raw} defs={defs} paths={paths} />
      })}
    </div>
  )
})
