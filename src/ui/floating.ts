import { useLayoutEffect, type RefObject } from 'react'
export type Side = 'top' | 'bottom' | 'left' | 'right'
export type Align = 'start' | 'center' | 'end'
export interface Anchor { getBoundingClientRect(): DOMRect }
const PAD = 8
/** Keeps `el` next to `anchor`: flips when there is no room, stays inside the window, follows scroll and resize. */
export function place(anchor: Anchor, el: HTMLElement, side: Side, align: Align, gap: number) {
  const a = anchor.getBoundingClientRect(), W = innerWidth, H = innerHeight
  el.style.maxHeight = ''
  const w = el.offsetWidth, h = el.offsetHeight
  const room = { top: a.top, bottom: H - a.bottom, left: a.left, right: W - a.right }
  const flip: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }
  const need = (side === 'top' || side === 'bottom' ? h : w) + gap + PAD
  if (room[side] < need && room[flip[side]] > room[side]) side = flip[side]
  const vert = side === 'top' || side === 'bottom'
  if (vert && h > room[side] - gap - PAD) el.style.maxHeight = `${Math.max(120, room[side] - gap - PAD)}px`
  const hh = el.offsetHeight
  let x = side === 'left' ? a.left - w - gap : side === 'right' ? a.right + gap : align === 'start' ? a.left : align === 'end' ? a.right - w : a.left + a.width / 2 - w / 2
  let y = side === 'top' ? a.top - hh - gap : side === 'bottom' ? a.bottom + gap : align === 'start' ? a.top : align === 'end' ? a.bottom - hh : a.top + a.height / 2 - hh / 2
  x = Math.max(PAD, Math.min(x, W - w - PAD)); y = Math.max(PAD, Math.min(y, H - hh - PAD))
  el.style.left = `${Math.round(x)}px`; el.style.top = `${Math.round(y)}px`
  const ox = Math.max(0, Math.min(w, a.left + a.width / 2 - x)), oy = Math.max(0, Math.min(hh, a.top + a.height / 2 - y))
  el.style.transformOrigin = vert ? `${ox}px ${side === 'top' ? '100%' : '0%'}` : `${side === 'left' ? '100%' : '0%'} ${oy}px`
}
export function useFloating(anchor: () => Anchor | null, ref: RefObject<HTMLElement | null>, open: boolean, side: Side, align: Align, gap: number) {
  useLayoutEffect(() => {
    if (!open) return
    const run = () => { const a = anchor(); if (a && ref.current) place(a, ref.current, side, align, gap) }
    run()
    const onScroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) run() }
    const ro = new ResizeObserver(run); if (ref.current) ro.observe(ref.current)
    addEventListener('resize', run); addEventListener('scroll', onScroll, true)
    return () => { ro.disconnect(); removeEventListener('resize', run); removeEventListener('scroll', onScroll, true) }
  })
}
