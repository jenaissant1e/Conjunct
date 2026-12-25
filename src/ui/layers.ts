import { useEffect, useRef, useSyncExternalStore } from 'react'
/** Stack of open popovers, menus and dialogs. Esc closes only the top one; a click outside closes the ones above it. */
interface Layer { inside: (t: Node) => boolean; close: () => void; outside: boolean }
let layers: Layer[] = []
const subs = new Set<() => void>()
const emit = () => subs.forEach(f => f())
let wired = false
function wire() {
  if (wired) return
  wired = true
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.isComposing || !layers.length) return
    e.preventDefault(); e.stopImmediatePropagation(); layers[layers.length - 1].close()
  }, true)
  window.addEventListener('pointerdown', e => {
    for (const l of [...layers].reverse()) { if (!l.outside || l.inside(e.target as Node)) return; l.close() }
  }, true)
}
export function useLayer(open: boolean, close: () => void, els: () => (Element | null | undefined)[], outside = true) {
  const r = useRef({ close, els }); r.current = { close, els }
  useEffect(() => {
    if (!open) return
    wire()
    const l: Layer = { outside, close: () => r.current.close(), inside: t => r.current.els().some(e => e?.contains(t)) }
    layers = [...layers, l]; emit()
    return () => { layers = layers.filter(x => x !== l); emit() }
  }, [open, outside])
}
export const layersOpen = () => layers.length
/** True while any popover, menu or dialog is open (native webviews sit above the page, so they hide themselves then). */
export const useOverlayOpen = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => layers.length > 0)
