import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { Annotation, EditorState, RangeSetBuilder } from '@codemirror/state'
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, placeholder, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { useEffect, useRef } from 'react'
import { score } from './notes'

const external = Annotation.define<boolean>()
const look = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.5em', fontWeight: '650', letterSpacing: '-0.015em' }, { tag: t.heading2, fontSize: '1.22em', fontWeight: '620' },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: '620' }, { tag: t.strong, fontWeight: '650' }, { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' }, { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--text-3)' },
  { tag: [t.link, t.url], color: 'var(--vt-ai)' }, { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '.92em' }, { tag: t.quote, color: 'var(--text-2)' },
])
const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text-1)', backgroundColor: 'transparent' }, '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-ui)', lineHeight: '1.65', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--accent)', padding: '4px 0 40vh' }, '.cm-line': { padding: '0' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' }, '.cm-placeholder': { color: 'var(--text-3)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { background: 'color-mix(in oklab, var(--accent) 26%, transparent)' },
  '.cm-tooltip': { background: 'var(--bg-2)', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-m)', boxShadow: 'var(--shadow-2)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-ui)', maxHeight: '240px', padding: '4px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '5px 8px', borderRadius: 'var(--r-s)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: 'var(--bg-3)', color: 'var(--text-1)' }, '.cm-completionDetail': { color: 'var(--text-3)', fontStyle: 'normal', marginLeft: '10px' },
  '.cm-panels': { background: 'var(--bg-1)', color: 'var(--text-1)', borderColor: 'var(--line)' }, '.cm-searchMatch': { background: 'color-mix(in oklab, var(--warn) 30%, transparent)' },
  '.cm-textfield': { background: 'var(--bg-2)', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-s)', color: 'var(--text-1)' }, '.cm-button': { background: 'var(--bg-2)', backgroundImage: 'none', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-s)', color: 'var(--text-1)' },
})
const linkMark = Decoration.mark({ class: 'vt-cm-link' }), tagMark = Decoration.mark({ class: 'vt-cm-tag' })
const marks = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(v: EditorView) { this.decorations = this.build(v) }
  update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view) }
  build(v: EditorView) {
    const b = new RangeSetBuilder<Decoration>()
    for (const { from, to } of v.visibleRanges) for (const m of v.state.sliceDoc(from, to).matchAll(/\[\[[^\[\]\n]+\]\]|(?<=^|\s)#\p{L}[\p{L}\p{N}_/-]*/gmu)) b.add(from + m.index, from + m.index + m[0].length, m[0][0] === '[' ? linkMark : tagMark)
    return b.finish()
  }
}, { decorations: p => p.decorations })

interface P { text: string; titles: () => { title: string; folder: string }[]; onChange(text: string): void; onBlur?(): void; onFollow?(target: string): void; line?: { n: number } | null; autoFocus?: boolean; hint?: string; label?: string }
/** Markdown editor. Outside changes to `text` are applied as the smallest edit, so the cursor stays put. */
export default function Editor(p: P) {
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null), props = useRef(p)
  props.current = p
  useEffect(() => {
    const links = (c: CompletionContext) => {
      const m = c.matchBefore(/\[\[[^\[\]\n|#]*/)
      if (!m) return null
      const q = m.text.slice(2), after = c.state.sliceDoc(c.pos, c.pos + 2)
      const options = props.current.titles().map(n => ({ n, s: score(q, n.title) })).filter(x => x.s >= 0).sort((a, b) => b.s - a.s).slice(0, 40)
        .map(({ n }) => ({ label: n.title, detail: n.folder || undefined, apply: (v: EditorView, _c: unknown, from: number, to: number) => { const end = after === ']]' ? to + 2 : to, insert = `${n.title}]]`; v.dispatch({ changes: { from, to: end, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' }) } }))
      return { from: m.from + 2, options, filter: false }
    }
    const v = (view.current = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.current.text,
        extensions: [
          history(), drawSelection(), EditorView.lineWrapping, markdown({ base: markdownLanguage }), syntaxHighlighting(look), theme, marks, search({ top: true }), closeBrackets(),
          autocompletion({ override: [links], icons: false }), placeholder(props.current.hint ?? 'Write here. Type [[ to link another note, # for a tag.'),
          keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ 'aria-label': props.current.label ?? 'Note text', spellcheck: 'true' }),
          EditorView.updateListener.of(u => { if (u.docChanged && !u.transactions.some(x => x.annotation(external))) props.current.onChange(u.state.doc.toString()) }),
          EditorView.domEventHandlers({
            blur: () => { props.current.onBlur?.() },
            mousedown: (e, v) => {
              if (!(e.ctrlKey || e.metaKey)) return
              const at = v.posAtCoords({ x: e.clientX, y: e.clientY }); if (at === null) return
              const line = v.state.doc.lineAt(at)
              for (const m of line.text.matchAll(/\[\[([^\[\]]+)\]\]/g)) if (at >= line.from + m.index && at <= line.from + m.index + m[0].length) { e.preventDefault(); props.current.onFollow?.(m[1]) }
            },
          }),
        ],
      }),
    }))
    if (props.current.autoFocus) { v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } }) }
    return () => { v.destroy(); view.current = null }
  }, [])
  useEffect(() => {
    const v = view.current; if (!v) return
    const now = v.state.doc.toString(), next = p.text
    if (now === next) return
    let a = 0, b = 0
    while (a < now.length && a < next.length && now[a] === next[a]) a++
    while (b < now.length - a && b < next.length - a && now[now.length - 1 - b] === next[next.length - 1 - b]) b++
    v.dispatch({ changes: { from: a, to: now.length - b, insert: next.slice(a, next.length - b) }, annotations: external.of(true) })
  }, [p.text])
  useEffect(() => {
    const v = view.current; if (!v || !p.line) return
    const l = v.state.doc.line(Math.min(v.state.doc.lines, p.line.n + 1))
    v.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: 'start', yMargin: 24 }) }); v.focus()
  }, [p.line])
  return <div className="vt-cm" ref={host} />
}
