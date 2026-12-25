// Open documents. One CodeMirror view is reused for every tab; each document keeps its own state (undo, cursor, scroll).
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { gotoLine, highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorSelection, EditorState, StateField, type Extension, type StateEffect, type Text, type TransactionSpec } from '@codemirror/state'
import { crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection, showTooltip, type Tooltip } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import * as L from './lib'
import { ask, getRoot, guard, onFs, save as keep, saved as kept, setFlag, useWs } from './ws'

interface Doc { path: string; root: string; state: EditorState; saved: Text; mtime: number; eol: L.Decoded['eol']; bom: boolean; readOnly: boolean; language: string; scroll?: StateEffect<unknown>; theirs?: { raw: string; mtime: number }; saving?: boolean; recheck?: boolean; exact?: boolean }
const docs = new Map<string, Doc>(), loading = new Map<string, Promise<void>>()
let view: EditorView | null = null, current: string | null = null

/* ---------- look ---------- */
const colours = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.moduleKeyword], color: 'var(--syn-key)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: 'var(--syn-str)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color], color: 'var(--syn-num)' },
  { tag: [t.comment, t.meta, t.processingInstruction], color: 'var(--syn-com)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName, t.heading], color: 'var(--syn-fn)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.macroName], color: 'var(--syn-type)' },
  { tag: [t.propertyName, t.attributeName, t.definition(t.variableName)], color: 'var(--syn-var)' },
  { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--text-2)' },
  { tag: t.heading, fontWeight: '600' }, { tag: t.strong, fontWeight: '600' }, { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--syn-fn)', textDecoration: 'underline' }, { tag: t.strikethrough, textDecoration: 'line-through' }, { tag: t.invalid, color: 'var(--bad)' },
])
const look = EditorView.theme({
  '&': { height: '100%', color: 'var(--text-1)', backgroundColor: 'transparent', fontSize: 'var(--fs-s)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { padding: '10px 0 40vh', caretColor: 'var(--text-1)' },
  '.cm-line': { padding: '0 16px 0 8px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text-1)', borderLeftWidth: '1.5px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { background: 'color-mix(in oklab, var(--accent) 26%, transparent)' },
  '.cm-activeLine': { backgroundColor: 'var(--hl)' },
  '.cm-content:focus-visible': { boxShadow: 'none' },
  '.cm-gutters': { backgroundColor: 'var(--bg-1)', color: 'var(--text-3)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 16px', minWidth: '44px' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-1)' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 2px', opacity: '0', transition: 'opacity var(--dur-1)' },
  '.cm-gutters:hover .cm-foldGutter .cm-gutterElement': { opacity: '1' },
  '.cm-foldPlaceholder': { background: 'var(--bg-3)', border: 'none', color: 'var(--text-2)', padding: '0 6px', borderRadius: '4px' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--bg-3)', boxShadow: '0 0 0 1px var(--line-strong)', borderRadius: '2px' },
  '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'transparent', color: 'var(--bad)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--bg-3)' },
  '.cm-searchMatch': { backgroundColor: 'var(--warn-soft)', boxShadow: 'inset 0 0 0 1px var(--warn)', borderRadius: '2px' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in oklab, var(--warn) 42%, transparent)' },
})
const phrases = EditorState.phrases.of({ 'Go to line': 'Go to line', go: 'Go', next: 'Next', previous: 'Previous', all: 'Select all', 'match case': 'Match case', 'by word': 'Whole word', regexp: 'Pattern', replace: 'Replace', 'replace all': 'Replace all', close: 'Close' })
/** Shared by the editor and the diff view. */
export const appearance: Extension = [look, syntaxHighlighting(colours), phrases, lineNumbers(), drawSelection(), highlightSpecialChars()]
export async function languageFor(path: string): Promise<{ name: string; ext: Extension }> {
  const d = LanguageDescription.matchFilename(languages, L.base(path))
  if (!d) return { name: 'Plain text', ext: [] }
  try { return { name: d.name, ext: await d.load() } } catch { return { name: d.name, ext: [] } }
}

/* ---------- ask about the selection ---------- */
function askSelection(v: EditorView): boolean {
  const { from, to, empty } = v.state.selection.main, d = current ? docs.get(current) : null
  if (empty || !d) return false
  const a = v.state.doc.lineAt(from), end = v.state.doc.lineAt(to), b = end.from === to && to > from && end.number > a.number ? end.number - 1 : end.number
  ask(L.selectionPrompt(L.rel(d.root, d.path), a.number, b, v.state.sliceDoc(from, to)))
  return true
}
const askTip = (s: EditorState): Tooltip | null => {
  const r = s.selection.main
  if (r.empty || s.selection.ranges.length > 1 || !s.sliceDoc(r.from, Math.min(r.to, r.from + 200)).trim()) return null
  return { pos: r.head, above: r.head <= r.anchor, arrow: false, create: v => {
    const dom = document.createElement('div'); dom.className = 'cd-asktip'
    const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Ask about this'; b.title = 'Ask about the selected code (Ctrl+L)'
    b.onmousedown = e => e.preventDefault(); b.onclick = () => askSelection(v)
    dom.append(b); return { dom }
  } }
}
const askField = StateField.define<Tooltip | null>({ create: askTip, update: (v, tr) => (tr.docChanged || tr.selection ? askTip(tr.state) : v), provide: f => showTooltip.from(f) })

/* ---------- state per document ---------- */
const langSlot = new Compartment(), wrapSlot = new Compartment(), roSlot = new Compartment()
const wraps = (path: string) => kept<boolean | null>('wrap', null) ?? /\.(md|markdown|txt|mdx)$/i.test(path)
function indentOf(text: string): string {
  const m = /^(\t| {2,8})\S/m.exec(text.slice(0, 20000)); if (!m) return '  '
  return m[1][0] === '\t' ? '\t' : m[1].length >= 4 && !/^ {2}\S/m.test(text.slice(0, 20000)) ? '    ' : '  '
}
const report = (s: EditorState) => { const r = s.selection.main, l = s.doc.lineAt(r.head); useWs.setState({ cursor: { line: l.number, col: r.head - l.from + 1, selected: s.selection.ranges.reduce((n, x) => n + x.to - x.from, 0) } }) }
function makeState(path: string, text: string, readOnly: boolean): EditorState {
  const k = L.norm(path)
  return EditorState.create({ doc: text, extensions: [
    keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => { void saveDoc(path); return true } },
      { key: 'Mod-l', preventDefault: true, run: askSelection },
      { key: 'Alt-z', run: () => { toggleWrap(); return true } },
    ]),
    appearance, askField, foldGutter({ openText: '⌄', closedText: '›' }), highlightActiveLine(), highlightActiveLineGutter(), history(), dropCursor(), EditorState.allowMultipleSelections.of(true),
    indentOnInput(), bracketMatching(), closeBrackets(), autocompletion(), rectangularSelection(), crosshairCursor(), highlightSelectionMatches(), search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
    indentUnit.of(indentOf(text)), EditorState.tabSize.of(4),
    langSlot.of([]), wrapSlot.of(wraps(path) ? EditorView.lineWrapping : []), roSlot.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
    EditorView.contentAttributes.of({ 'aria-label': `Editing ${L.base(path)}`, spellcheck: 'false' }),
    EditorView.updateListener.of(u => {
      const d = docs.get(k); if (!d) return
      d.state = u.state
      if (u.docChanged) touched(d)
      if ((u.selectionSet || u.docChanged) && current === k) report(u.state)
    }),
  ] })
}
/** Applies a transaction whether or not the document is the one on screen. */
function apply(d: Doc, spec: TransactionSpec) {
  if (view && current === L.norm(d.path)) view.dispatch(spec)
  else { const before = d.state.doc; d.state = d.state.update(spec).state; if (!before.eq(d.state.doc)) touched(d) }
}
const isDirty = (d: Doc) => !d.state.doc.eq(d.saved)
function touched(d: Doc) { setFlag(d.path, { dirty: isDirty(d) }); keepDraftsSoon(); for (const f of edited) f(d.path) }

/* ---------- for reviewing: what is in the editor but not on disk ---------- */
const edited = new Set<(path: string) => void>()
export const onEdit = (cb: (path: string) => void) => { edited.add(cb); return () => { edited.delete(cb) } }
export const dirtyPaths = () => [...docs.values()].filter(isDirty).map(d => d.path)
export const unsavedText = (path: string) => { const d = docs.get(L.norm(path)); return d && isDirty(d) ? L.encode(d.state.doc.toString(), d) : null }
/** Changes an open document to exactly this text, as one step that Ctrl+Z takes back. */
export function setText(path: string, raw: string) {
  const d = docs.get(L.norm(path)); if (!d) return
  const to = L.decode(raw); if (L.encode(to.text, to) !== raw) throw new Error('This file mixes line endings, and it has unsaved edits. Save it first, then revert.')
  if (to.eol !== d.eol) { d.eol = to.eol; d.exact = true }
  const c = L.minimalChange(d.state.doc.toString(), to.text); if (c) apply(d, { changes: c, userEvent: 'revert' })
}

/* ---------- unsaved edits survive closing the app or switching folder ---------- */
interface Draft { path: string; root: string; text: string; mtime: number }
let draftTimer: ReturnType<typeof setTimeout> | undefined
export const drafts = () => kept<Draft[]>('unsaved', [])
function keepDrafts(): boolean {
  clearTimeout(draftTimer)
  const mine = [...docs.values()], here = new Set(mine.map(d => L.norm(d.path)))
  const list = [...drafts().filter(x => !here.has(L.norm(x.path))), ...mine.filter(isDirty).map(d => ({ path: d.path, root: d.root, text: d.state.doc.toString(), mtime: d.mtime }))]
  return keep('unsaved', list)
}
const keepDraftsSoon = () => { clearTimeout(draftTimer); draftTimer = setTimeout(keepDrafts, 700) }
const dropDraft = (path: string) => { const k = L.norm(path), l = drafts(); if (l.some(x => L.norm(x.path) === k)) keep('unsaved', l.filter(x => L.norm(x.path) !== k)) }

/* ---------- load, save, follow the disk ---------- */
export function load(path: string): Promise<void> {
  const k = L.norm(path)
  if (docs.has(k)) return Promise.resolve()
  const run = loading.get(k) ?? (async () => {
    setFlag(path, { state: 'loading', error: undefined })
    try {
      const f = await api.fsRead(path)
      if (!isOpen(path)) return setFlag(path, null)
      if (f.binary) return setFlag(path, { state: 'binary' })
      const dec = L.decode(f.text), state = makeState(path, dec.text, f.truncated)
      const d: Doc = { path, root: getRoot() ?? L.parent(path), state, saved: state.doc, mtime: f.mtime, eol: dec.eol, bom: dec.bom, readOnly: f.truncated, language: '' }
      docs.set(k, d); setFlag(path, { state: 'ready', readOnly: f.truncated, dirty: false, disk: undefined })
      const draft = f.truncated ? undefined : drafts().find(x => L.norm(x.path) === k), c = draft && L.minimalChange(dec.text, draft.text)
      if (draft && c) {
        d.state = state.update({ changes: c }).state; touched(d)
        if (draft.mtime !== f.mtime) { d.theirs = { raw: f.text, mtime: f.mtime }; setFlag(path, { disk: 'changed' }) }
      } else if (draft) dropDraft(path)
      // Text first, colours a moment later: opening a file never waits for its language pack.
      void languageFor(path).then(lang => { if (docs.get(k) !== d) return; d.language = lang.name; apply(d, { effects: langSlot.reconfigure(lang.ext) }); if (current === k) useWs.setState({ language: lang.name }) })
    } catch (e) { setFlag(path, { state: 'error', error: e instanceof Error ? e.message : String(e) }) }
    finally { loading.delete(k) }
  })()
  loading.set(k, run); return run
}
const isOpen = (path: string) => { const k = L.norm(path); return useStore.getState().openFiles.some(f => L.norm(f) === k) }

export async function saveDoc(path: string): Promise<boolean> {
  const d = docs.get(L.norm(path)), st = useStore.getState(); if (!d || d.readOnly) return true
  if (d.saving) return false
  if (!isDirty(d) && !d.theirs && !flagOf(path)?.disk) return true
  if (d.theirs) { st.toast('This file also changed on disk. Choose which version to keep first.', 'info'); return false }
  d.saving = true
  const snap = d.state.doc, gone = flagOf(path)?.disk === 'gone'
  try {
    const r = await api.fsWrite(d.path, L.encode(snap.toString(), d), gone ? undefined : d.mtime, d.exact)
    d.mtime = r.mtime; d.saved = snap; d.exact = false; setFlag(path, { dirty: isDirty(d), disk: undefined }); if (isDirty(d)) keepDraftsSoon(); else dropDraft(path)
    return true
  } catch (e) {
    d.saving = false
    await check(d)
    if (!d.theirs) st.toast(e instanceof Error ? e.message : String(e), 'error')
    return false
  } finally { d.saving = false; if (d.recheck) { d.recheck = false; void check(d) } }
}
const flagOf = (path: string) => useWs.getState().flags[L.norm(path)]
export const saveAll = async () => { for (const d of [...docs.values()]) if (isDirty(d) && !(await saveDoc(d.path))) return false; return true }

function reload(d: Doc, raw: string, mtime: number) {
  const dec = L.decode(raw), c = L.minimalChange(d.state.doc.toString(), dec.text)
  d.eol = dec.eol; d.bom = dec.bom; d.mtime = mtime; d.theirs = undefined
  d.saved = d.state.toText(dec.text)
  if (c) apply(d, { changes: c, userEvent: 'reload' })
  setFlag(d.path, { dirty: isDirty(d), disk: undefined }); if (!isDirty(d)) dropDraft(d.path)
}
/** Compares one open document with the disk. Clean documents follow it; documents with edits ask. */
async function check(d: Doc) {
  if (d.saving) { d.recheck = true; return }
  let f
  try { f = await api.fsRead(d.path) } catch { if (docs.get(L.norm(d.path)) === d && !d.saving) setFlag(d.path, { disk: 'gone' }); return }
  if (docs.get(L.norm(d.path)) !== d) return
  if (d.saving) { d.recheck = true; return }
  if (f.binary || d.readOnly) return
  const disk = L.decode(f.text)
  if (disk.text === d.saved.toString()) { if (!isDirty(d)) { d.eol = disk.eol; d.bom = disk.bom } d.mtime = f.mtime; d.theirs = undefined; setFlag(d.path, { disk: undefined }); return }
  if (!isDirty(d) || disk.text === d.state.doc.toString()) return reload(d, f.text, f.mtime)
  d.theirs = { raw: f.text, mtime: f.mtime }; setFlag(d.path, { disk: 'changed' })
}
export const theirs = (path: string) => { const d = docs.get(L.norm(path)); return d?.theirs ? { disk: L.decode(d.theirs.raw).text, mine: d.state.doc.toString() } : null }
export function resolve(path: string, keepMine: boolean) {
  const d = docs.get(L.norm(path)); if (!d?.theirs) return
  if (!keepMine) return reload(d, d.theirs.raw, d.theirs.mtime)
  d.mtime = d.theirs.mtime; d.theirs = undefined; setFlag(path, { disk: undefined }); void saveDoc(path)
}
/** Forgets a document. With `discard`, its unsaved edits go too. */
export function drop(path: string, discard: boolean) {
  const k = L.norm(path)
  if (discard) dropDraft(path); else if (docs.get(k) && isDirty(docs.get(k)!)) keepDrafts()
  docs.delete(k); setFlag(path, null); if (current === k) hide()
}
export const isDirtyPath = (path: string) => { const d = docs.get(L.norm(path)); return !!d && isDirty(d) }

onFs(paths => { const hit = new Set(paths.map(L.norm)); for (const [k, d] of docs) if (!paths.length || hit.has(k) || [...hit].some(h => k.startsWith(h + '/'))) void check(d) })
addEventListener('beforeunload', () => { if ([...docs.values()].some(isDirty)) keepDrafts() })
// Tabs closed anywhere in the app (project switch, palette) release their documents here.
useStore.subscribe((s, p) => { if (s.openFiles === p.openFiles) return; const open = new Set(s.openFiles.map(L.norm)); for (const d of [...docs.values()]) if (!open.has(L.norm(d.path))) drop(d.path, false) })

/* ---------- the one view ---------- */
// Autocompletion checks its own field a moment after focus leaves, so even the empty state carries it.
const blank = () => EditorState.create({ extensions: [look, autocompletion()] })
let scrolled: ReturnType<typeof setTimeout> | undefined
export function mount(parent: HTMLElement) {
  view?.destroy(); const v = view = new EditorView({ parent, state: blank() }); current = null
  v.scrollDOM.addEventListener('scroll', () => { clearTimeout(scrolled); scrolled = setTimeout(place, 80) }, { passive: true })
}
/** Notes the scroll position while the editor is on screen; once hidden, it can no longer be measured. */
function place() { const d = current ? docs.get(current) : null; if (d && view?.scrollDOM.clientHeight) d.scroll = view.scrollSnapshot() }
export function unmount() { stash(); view?.destroy(); view = null; current = null; useWs.setState({ cursor: null, language: '' }) }
function stash() { const d = current ? docs.get(current) : null; if (d && view) { d.state = view.state; clearTimeout(scrolled); place() } }
export function hide() { stash(); current = null; useWs.setState({ cursor: null, language: '' }); if (view) view.setState(blank()) }
export function show(path: string, line: number | null, focus: boolean) {
  const k = L.norm(path), d = docs.get(k); if (!view || !d) return
  if (current !== k) { stash(); current = k; view.setState(d.state); if (d.scroll && line === null) view.dispatch({ effects: d.scroll }) }
  if (line !== null) {
    const l = view.state.doc.line(L.clamp(line, 1, view.state.doc.lines))
    view.dispatch({ selection: EditorSelection.cursor(l.from), effects: EditorView.scrollIntoView(l.from, { y: 'center' }) })
  }
  report(view.state); useWs.setState({ language: d.language })
  if (focus) view.focus()
}
export function toggleWrap() {
  const on = !wraps(current ?? ''); keep('wrap', on)
  for (const d of docs.values()) apply(d, { effects: wrapSlot.reconfigure(on ? EditorView.lineWrapping : []) })
}
export const find = () => { if (view && current) { view.focus(); openSearchPanel(view) } }
export const goToLine = () => { if (view && current) { view.focus(); gotoLine(view) } }
export const saveCurrent = () => guard(async () => { const d = current && docs.get(current); if (d) await saveDoc(d.path) })
