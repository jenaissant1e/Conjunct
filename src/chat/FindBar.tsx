import { useEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { IconButton } from '../ui'
import { useLayer } from '../ui/layers'

const MAX = 2000
/** Finds text that may run across bold, links or code inside one block. */
function ranges(root: HTMLElement, query: string): Range[] {
  const q = query.toLowerCase(), out: Range[] = []; if (!q) return out
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement?.closest('button, .ch-acts, .ch-who, .ui-spin') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
  let nodes: { n: Text; at: number }[] = [], text = '', block: Element | null = null
  const flush = () => {
    const low = text.toLowerCase()
    if (low.length === text.length) for (let i = low.indexOf(q); i >= 0 && out.length < MAX; i = low.indexOf(q, i + q.length)) {
      const find = (p: number) => { let k = nodes.length - 1; while (k > 0 && nodes[k].at > p) k--; return nodes[k] }
      const a = find(i), b = find(i + q.length - 1), r = document.createRange()
      r.setStart(a.n, i - a.at); r.setEnd(b.n, i + q.length - b.at); out.push(r)
    }
    nodes = []; text = ''
  }
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const b = n.parentElement!.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, .ch-user, .ch-diff-l, article')
    if (b !== block) { flush(); block = b }
    nodes.push({ n, at: text.length }); text += n.data
  }
  flush(); return out
}
export function FindBar({ root, onClose, onJump, onQuery, version }: { root: RefObject<HTMLElement | null>; onClose: () => void; onJump: () => void; onQuery: (q: string) => void; version: unknown }) {
  const [q, setQ] = useState(''), [hits, setHits] = useState<Range[]>([]), [at, setAt] = useState(0), input = useRef<HTMLInputElement>(null), bar = useRef<HTMLDivElement>(null)
  useLayer(true, onClose, () => [bar.current], false)
  useEffect(() => { input.current?.focus(); const again = () => { input.current?.focus(); input.current?.select() }; addEventListener('vc:find', again); return () => { removeEventListener('vc:find', again); CSS.highlights?.delete('ch-find'); CSS.highlights?.delete('ch-find-at') } }, [])
  useEffect(() => { const t = setTimeout(() => { const l = root.current && q.trim() ? ranges(root.current, q) : []; setHits(l); setAt(a => Math.min(a, Math.max(0, l.length - 1))) }, 90); return () => clearTimeout(t) }, [q, version, root])
  useEffect(() => { setAt(0); onQuery(q) }, [q, onQuery])
  useEffect(() => {
    if (!CSS.highlights) return
    CSS.highlights.set('ch-find', new Highlight(...hits)); const cur = hits[at]
    if (cur) CSS.highlights.set('ch-find-at', new Highlight(cur)); else CSS.highlights.delete('ch-find-at')
  }, [hits, at])
  const show = (i: number) => { if (!hits.length) return; const n = (i + hits.length) % hits.length; setAt(n); onJump(); hits[n].startContainer.parentElement?.scrollIntoView({ block: 'center' }) }
  useEffect(() => { if (hits.length && q) { onJump(); hits[Math.min(at, hits.length - 1)]?.startContainer.parentElement?.scrollIntoView({ block: 'nearest' }) } }, [hits.length, q])
  return (
    <div className="ch-find" role="search" ref={bar}>
      <Search size={14} aria-hidden /><input ref={input} value={q} placeholder="Find in chat" aria-label="Find in chat" spellCheck={false} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); show(at + (e.shiftKey ? -1 : 1)) } }} />
      <span className="ch-dim ch-num" aria-live="polite">{q.trim() ? (hits.length ? `${at + 1} of ${hits.length}${hits.length === MAX ? '+' : ''}` : 'No results') : ''}</span>
      <IconButton size="s" label="Previous" disabled={!hits.length} onClick={() => show(at - 1)}><ChevronUp size={14} /></IconButton><IconButton size="s" label="Next" disabled={!hits.length} onClick={() => show(at + 1)}><ChevronDown size={14} /></IconButton><IconButton size="s" label="Close" onClick={onClose}><X size={14} /></IconButton>
    </div>
  )
}
