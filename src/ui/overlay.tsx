import { cloneElement, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { X } from 'lucide-react'
import { useFloating, type Align, type Anchor, type Side } from './floating'
import { useLayer } from './layers'
import { Button, cx, IconButton, Kbd, TextField } from './controls'

const POP = { type: 'spring', stiffness: 620, damping: 40, mass: .7 } as const
const setRef = <E,>(r: Ref<E> | undefined, el: E | null) => { if (typeof r === 'function') r(el); else if (r) (r as { current: E | null }).current = el }
type AnyEl = ReactElement<any>

/* ---------- Tooltip ---------- */
let lastTip = 0
export function Tooltip({ label, children, side = 'top' }: { label: ReactNode; children: ReactElement; side?: Side }) {
  const [open, setOpen] = useState(false), anchor = useRef<HTMLElement | null>(null), tip = useRef<HTMLDivElement>(null), t = useRef(0)
  const c = children as AnyEl, own = c.props
  const show = (delay: number) => { clearTimeout(t.current); t.current = window.setTimeout(() => setOpen(true), Date.now() - lastTip < 250 ? 0 : delay) }
  const hide = () => { clearTimeout(t.current); setOpen(o => { if (o) lastTip = Date.now(); return false }) }
  useEffect(() => () => clearTimeout(t.current), [])
  useFloating(() => anchor.current, tip, open, side, 'center', 7)
  const inner = own.ref as Ref<HTMLElement> | undefined
  const ref = useCallback((el: HTMLElement | null) => { anchor.current = el; setRef(inner, el) }, [inner])
  return (
    <>
      {cloneElement(c, {
        ref,
        onPointerEnter: (e: any) => { own.onPointerEnter?.(e); if (e.pointerType !== 'touch' && label) show(420) },
        onPointerLeave: (e: any) => { own.onPointerLeave?.(e); hide() },
        onPointerDown: (e: any) => { own.onPointerDown?.(e); hide() },
        onFocus: (e: any) => { own.onFocus?.(e); if (label && e.currentTarget.matches(':focus-visible')) show(420) },
        onBlur: (e: any) => { own.onBlur?.(e); hide() },
      })}
      {open && createPortal(<div ref={tip} role="tooltip" className="ui-tip">{label}</div>, document.body)}
    </>
  )
}

/* ---------- Popover ---------- */
export interface PopoverProps { trigger: ReactElement; open?: boolean; onOpenChange?: (o: boolean) => void; children: ReactNode | ((close: () => void) => ReactNode); align?: Align; side?: Side; className?: string; style?: CSSProperties; label?: string }
export function Popover({ trigger, open: ctl, onOpenChange, children, align = 'start', side = 'bottom', className, style, label }: PopoverProps) {
  const [own, setOwn] = useState(false), open = ctl ?? own
  const anchor = useRef<HTMLElement | null>(null)
  const set = (o: boolean) => { setOwn(o); onOpenChange?.(o) }
  const close = () => { if (panelHasFocus()) anchor.current?.focus({ preventScroll: true }); set(false) }
  const panel = useRef<HTMLDivElement>(null)
  const panelHasFocus = () => !!panel.current?.contains(document.activeElement)
  const t = trigger as AnyEl, inner = t.props.ref as Ref<HTMLElement> | undefined
  const ref = useCallback((el: HTMLElement | null) => { anchor.current = el; setRef(inner, el) }, [inner])
  return (
    <>
      {cloneElement(t, { ref, 'aria-expanded': open, 'aria-haspopup': t.props['aria-haspopup'] ?? 'dialog', onClick: (e: any) => { t.props.onClick?.(e); if (!e.defaultPrevented) (open ? close() : set(true)) } })}
      <Floating open={open} close={close} anchor={() => anchor.current} align={align} side={side} className={className} style={style} panel={panel} label={label}>
        {typeof children === 'function' ? children(close) : children}
      </Floating>
    </>
  )
}
function Floating({ open, close, anchor, align, side, className, style, panel, children, label, role }: { open: boolean; close: () => void; anchor: () => (Anchor & Partial<Element>) | null; align: Align; side: Side; className?: string; style?: CSSProperties; panel: React.RefObject<HTMLDivElement | null>; children: ReactNode; label?: string; role?: string }) {
  useLayer(open, close, () => { const a = anchor(); return [panel.current, a instanceof Element ? a : null] })
  useFloating(anchor, panel, open, side, align, 6)
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div ref={panel} role={role} aria-label={label} className={cx('ui-pop', className)} style={style}
          initial={{ opacity: 0, scale: .95, y: side === 'top' ? 4 : -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: .98, transition: { duration: .1 } }} transition={POP}>
          {children}
        </motion.div>
      )}
    </AnimatePresence>, document.body)
}

/* ---------- Menu ---------- */
export type MenuItem = { label: string; icon?: ReactNode; shortcut?: string; danger?: boolean; disabled?: boolean; onSelect: () => void } | 'sep'
function MenuList({ items, close, label }: { items: MenuItem[]; close: () => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null), [hot, setHot] = useState(-1)
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [])
  const step = (from: number, d: number) => { for (let n = 0, i = from; n < items.length; n++) { i = (i + d + items.length) % items.length; const it = items[i]; if (it !== 'sep' && !it.disabled) return i } return from }
  const run = (it?: MenuItem) => { if (!it || it === 'sep' || it.disabled) return; close(); it.onSelect() }
  return (
    <div ref={ref} role="menu" aria-label={label} tabIndex={-1} className="ui-list" onPointerLeave={() => setHot(-1)} onKeyDown={e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setHot(step(hot, 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setHot(step(hot < 0 ? 0 : hot, -1)) }
      else if (e.key === 'Home') { e.preventDefault(); setHot(step(-1, 1)) } else if (e.key === 'End') { e.preventDefault(); setHot(step(0, -1)) }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(items[hot]) }
      else if (e.key === 'Tab') { e.preventDefault(); close() }
      else if (e.key.length === 1 && !e.ctrlKey) { const i = items.findIndex((it, j) => j > hot && it !== 'sep' && it.label.toLowerCase().startsWith(e.key.toLowerCase())); if (i >= 0) setHot(i) }
    }}>
      {items.map((it, i) => it === 'sep' ? <div key={i} role="separator" className="ui-sep" /> : (
        <div key={i} role="menuitem" aria-disabled={it.disabled} className={cx('ui-item', i === hot && 'is-hot', it.danger && 'is-danger')} onPointerMove={() => hot !== i && !it.disabled && setHot(i)} onClick={e => { e.stopPropagation(); run(it) }}>
          <span className="ui-item-icon">{it.icon}</span><span className="ui-item-label">{it.label}</span>{it.shortcut && <Kbd>{it.shortcut}</Kbd>}
        </div>
      ))}
    </div>
  )
}
export function Menu({ trigger, items, align = 'start', side = 'bottom', label }: { trigger: ReactElement; items: MenuItem[]; align?: Align; side?: Side; label?: string }) {
  return <Popover trigger={cloneElement(trigger as AnyEl, { 'aria-haspopup': 'menu' })} align={align} side={side} className="ui-menu">{close => <MenuList items={items} close={close} label={label} />}</Popover>
}

/* ---------- Dialog ---------- */
const FOCUSABLE = 'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])'
export function Dialog({ open, onClose, title, children, footer, width = 440 }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null), back = useRef<Element | null>(null), id = useId()
  useLayer(open, onClose, () => [ref.current], false)
  useEffect(() => {
    if (!open) return
    back.current = document.activeElement
    const el = ref.current; if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>('[data-autofocus],[autofocus],.ui-dialog-body input,.ui-dialog-body textarea') ?? el).focus()
    return () => { if (back.current instanceof HTMLElement && back.current.isConnected) back.current.focus({ preventScroll: true }) }
  }, [open])
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="ui-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .16 }} onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
          <motion.div ref={ref} role="dialog" aria-modal aria-labelledby={id} tabIndex={-1} className="ui-dialog" style={{ width }}
            initial={{ opacity: 0, scale: .95, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: .98, y: 4, transition: { duration: .13 } }} transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            onKeyDown={e => {
              if (e.key !== 'Tab') return
              const f = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]; if (!f.length) return
              const a = document.activeElement, edge = e.shiftKey ? f[0] : f[f.length - 1]
              if (a === edge || a === ref.current && e.shiftKey) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus() }
            }}>
            <header className="ui-dialog-head"><h2 id={id}>{title}</h2><IconButton label="Close" size="s" onClick={onClose}><X size={16} /></IconButton></header>
            <div className="ui-dialog-body">{children}</div>
            {footer && <footer className="ui-dialog-foot">{footer}</footer>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>, document.body)
}

/* ---------- Imperative: confirm(), prompt(), contextMenu() ---------- */
type Req = { kind: 'confirm'; title: string; body: ReactNode; action: string; danger?: boolean; done: (v: boolean) => void } | { kind: 'prompt'; title: string; label: string; value?: string; action: string; done: (v: string | null) => void }
interface Host { req: Req | null; ctx: { x: number; y: number; items: MenuItem[] } | null }
let host: Host = { req: null, ctx: null }
const subs = new Set<() => void>(), setHost = (p: Partial<Host>) => { host = { ...host, ...p }; subs.forEach(f => f()) }
const cancelOpen = () => { const r = host.req; if (r?.kind === 'confirm') r.done(false); else r?.done(null) }
export const confirm = (o: { title: string; body: ReactNode; action: string; danger?: boolean }) => new Promise<boolean>(done => { cancelOpen(); setHost({ req: { kind: 'confirm', ...o, done } }) })
export const prompt = (o: { title: string; label: string; value?: string; action: string }) => new Promise<string | null>(done => { cancelOpen(); setHost({ req: { kind: 'prompt', ...o, done } }) })
/** Right-click menu: onContextMenu={e => contextMenu(e, items)} */
export const contextMenu = (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }, items: MenuItem[]) => { e.preventDefault(); e.stopPropagation(); setHost({ ctx: { x: e.clientX, y: e.clientY, items } }) }

/** Mounted once by App. */
export function UiHost() {
  const h = useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, () => host)
  const last = useRef<Req | null>(null), [text, setText] = useState(''), panel = useRef<HTMLDivElement>(null)
  if (h.req) last.current = h.req
  const r = last.current
  useEffect(() => { if (h.req?.kind === 'prompt') setText(h.req.value ?? '') }, [h.req])
  const end = (ok: boolean) => { const q = host.req; if (!q) return; setHost({ req: null }); if (q.kind === 'confirm') q.done(ok); else q.done(ok ? text.trim() : null) }
  const ctx = h.ctx, pt = useRef<Anchor>({ getBoundingClientRect: () => new DOMRect() }); if (ctx) pt.current = { getBoundingClientRect: () => new DOMRect(ctx.x, ctx.y, 0, 0) }
  const lastItems = useRef<MenuItem[]>([]); if (ctx) lastItems.current = ctx.items
  return (
    <>
      <Dialog open={!!h.req} onClose={() => end(false)} title={r?.title ?? ''} width={400} footer={<>
        <Button variant="ghost" onClick={() => end(false)}>Cancel</Button>
        <Button variant={r?.kind === 'confirm' && r.danger ? 'danger' : 'primary'} disabled={r?.kind === 'prompt' && !text.trim()} data-autofocus={r?.kind === 'confirm' || undefined} onClick={() => end(true)}>{r?.action}</Button>
      </>}>
        {r?.kind === 'prompt'
          ? <TextField key={r.title} label={r.label} value={text} autoFocus onFocus={e => e.target.select()} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && text.trim() && !e.nativeEvent.isComposing) end(true) }} />
          : <div className="ui-dialog-text">{r?.kind === 'confirm' && r.body}</div>}
      </Dialog>
      <Floating key={ctx ? `${ctx.x},${ctx.y}` : 'ctx'} open={!!ctx} close={() => setHost({ ctx: null })} anchor={() => pt.current} align="start" side="bottom" className="ui-menu" panel={panel}>
        <MenuList items={lastItems.current} close={() => setHost({ ctx: null })} />
      </Floating>
    </>
  )
}
