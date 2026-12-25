import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode, type Ref } from 'react'
import { motion } from 'motion/react'
import { Check, ChevronDown, UserRound } from 'lucide-react'
import { BRAND, logo } from '../lib/brand'
import { useStore } from '../lib/store'
import type { Brand } from '../lib/types'
import { Popover, Tooltip } from './overlay'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

export function Button({ variant = 'soft', size = 'm', icon, loading, className, children, disabled, ...p }: { variant?: 'primary' | 'ghost' | 'soft' | 'danger'; size?: 's' | 'm'; icon?: ReactNode; loading?: boolean } & ComponentProps<'button'>) {
  return (
    <button type="button" {...p} disabled={disabled || loading} aria-busy={loading || undefined} className={cx('ui-btn', `ui-btn-${variant}`, `ui-btn-${size}`, loading && 'is-loading', className)}>
      {loading ? <Spinner size={14} /> : icon}{children != null && <span className="ui-btn-label">{children}</span>}
    </button>
  )
}

export function IconButton({ label, active, size = 'm', children, className, tip = 'bottom', ...p }: { label: string; active?: boolean; size?: 's' | 'm' | 'l'; children: ReactNode; tip?: 'top' | 'bottom' | 'left' | 'right' } & Omit<ComponentProps<'button'>, 'size'>) {
  return (
    <Tooltip label={label} side={tip}>
      <button type="button" aria-label={label} aria-pressed={active} {...p} className={cx('ui-iconbtn', `ui-iconbtn-${size}`, active && 'is-active', className)}>{children}</button>
    </Tooltip>
  )
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (b: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="ui-switch" onClick={() => onChange(!checked)}><span className="ui-switch-knob" /></button>
}

export function Segmented<V extends string>({ value, options, onChange, label, iconOnly }: { value: V; options: { value: V; label: string; icon?: ReactNode }[]; onChange: (v: V) => void; label: string; iconOnly?: boolean }) {
  const id = useId(), ref = useRef<HTMLDivElement>(null)
  const move = (d: number) => {
    const i = options.findIndex(o => o.value === value), n = options[(i + d + options.length) % options.length]
    onChange(n.value); ref.current?.querySelectorAll('button')[options.indexOf(n)]?.focus()
  }
  return (
    <div ref={ref} role="radiogroup" aria-label={label} className="ui-seg" onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(1) } if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(-1) } }}>
      {options.map(o => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} className="ui-seg-opt" aria-label={iconOnly ? o.label : undefined} title={iconOnly ? o.label : undefined} onClick={() => onChange(o.value)}>
          {o.value === value && <motion.span layoutId={id} className="ui-seg-thumb" transition={{ type: 'spring', stiffness: 520, damping: 38 }} />}
          <span className="ui-seg-label">{o.icon}{!iconOnly && o.label}</span>
        </button>
      ))}
    </div>
  )
}

/** One-colour marks are drawn near-white; the daylight theme inverts them. */
const MONO = new Set<Brand>(['openai', 'grok', 'longcat', 'opencode', 'xiaomimimo', 'zai', 'kimi', 'codex', 'api'])
export function Logo({ brand, size = 16, className }: { brand: Brand; size?: number; className?: string }) {
  return <img src={logo(brand)} alt="" width={size} height={size} draggable={false} className={cx('ui-logo', MONO.has(brand) && 'is-mono', className)} />
}

/** A logo on a soft tile in the company's own colour. */
export function LogoTile({ brand, size = 26 }: { brand: Brand; size?: number }) {
  return <span className="ui-logotile" style={{ width: size, height: size, '--tile': BRAND[brand]?.accent } as CSSProperties}><Logo brand={brand} size={Math.round(size * .6)} /></span>
}

type FieldBase = { label?: string; hint?: ReactNode; error?: string; icon?: ReactNode }
export function TextField({ label, hint, error, icon, className, id, ...p }: FieldBase & ComponentProps<'input'>) {
  const auto = useId(), fid = id ?? auto
  return (
    <div className={cx('ui-field', className)}>
      {label && <label htmlFor={fid}>{label}</label>}
      <div className={cx('ui-input', error && 'is-bad')}>{icon}<input id={fid} spellCheck={false} autoComplete="off" aria-invalid={!!error || undefined} aria-describedby={hint || error ? `${fid}-h` : undefined} {...p} /></div>
      {(error || hint) && <div id={`${fid}-h`} className={cx('ui-hint', error && 'is-bad')}>{error || hint}</div>}
    </div>
  )
}
export function TextArea({ label, hint, error, icon: _i, className, id, ...p }: FieldBase & ComponentProps<'textarea'>) {
  const auto = useId(), fid = id ?? auto
  return (
    <div className={cx('ui-field', className)}>
      {label && <label htmlFor={fid}>{label}</label>}
      <textarea id={fid} className={cx('ui-textarea', error && 'is-bad')} aria-invalid={!!error || undefined} {...p} />
      {(error || hint) && <div className={cx('ui-hint', error && 'is-bad')}>{error || hint}</div>}
    </div>
  )
}

export interface SelectOption<V extends string> { value: V; label: string; icon?: ReactNode; hint?: string; disabled?: boolean }
export function Select<V extends string>({ value, options, onChange, label, placeholder = 'Choose', disabled, className }: { value: V | null | undefined; options: SelectOption<V>[]; onChange: (v: V) => void; label: string; placeholder?: string; disabled?: boolean; className?: string }) {
  const [open, setOpen] = useState(false), [i, setI] = useState(0), list = useRef<HTMLDivElement>(null), typed = useRef({ s: '', t: 0 })
  const cur = options.find(o => o.value === value)
  useEffect(() => { if (open) { setI(Math.max(0, options.findIndex(o => o.value === value))); requestAnimationFrame(() => list.current?.focus()) } }, [open])
  useEffect(() => { if (open) list.current?.children[i]?.scrollIntoView({ block: 'nearest' }) }, [i, open])
  const pick = (o?: SelectOption<V>) => { if (!o || o.disabled) return; setOpen(false); if (o.value !== value) onChange(o.value) }
  const key = (e: React.KeyboardEvent) => {
    const n = options.length
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((i + 1) % n) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((i - 1 + n) % n) }
    else if (e.key === 'Home') { e.preventDefault(); setI(0) } else if (e.key === 'End') { e.preventDefault(); setI(n - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(options[i]) }
    else if (e.key.length === 1) {
      const t = typed.current; t.s = Date.now() - t.t < 600 ? t.s + e.key.toLowerCase() : e.key.toLowerCase(); t.t = Date.now()
      const f = options.findIndex(o => o.label.toLowerCase().startsWith(t.s)); if (f >= 0) setI(f)
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen} align="start" className="ui-select-pop" trigger={
      <button type="button" aria-haspopup="listbox" aria-label={label} disabled={disabled} className={cx('ui-select', className)} onKeyDown={e => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setOpen(true) } }}>
        {cur?.icon}<span className="ui-select-label">{cur?.label ?? placeholder}</span><ChevronDown size={14} />
      </button>}>
      <div ref={list} role="listbox" aria-label={label} tabIndex={-1} className="ui-list" onKeyDown={key} aria-activedescendant={undefined}>
        {options.map((o, j) => (
          <div key={o.value} role="option" aria-selected={o.value === value} aria-disabled={o.disabled} className={cx('ui-item', j === i && 'is-hot')} onPointerMove={() => i !== j && setI(j)} onClick={() => pick(o)}>
            {o.icon}<span className="ui-item-label">{o.label}{o.hint && <small>{o.hint}</small>}</span>{o.value === value && <Check size={14} />}
          </div>
        ))}
      </div>
    </Popover>
  )
}

export function Empty({ icon, title, body, action }: { icon: ReactNode; title: string; body: ReactNode; action?: ReactNode }) {
  return <div className="ui-empty"><div className="ui-empty-icon" aria-hidden>{icon}</div><h3>{title}</h3><p>{body}</p>{action && <div className="ui-empty-action">{action}</div>}</div>
}
export const Spinner = ({ size = 16, label }: { size?: number; label?: string }) => (
  <svg className="ui-spin" width={size} height={size} viewBox="0 0 16 16" role={label ? 'status' : undefined} aria-label={label} aria-hidden={label ? undefined : true}><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.75" opacity=".22" /><path d="M8 1.75A6.25 6.25 0 0 1 14.25 8" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" /></svg>
)
/** <Kbd>Ctrl+K</Kbd> draws one key per part. */
export const Kbd = ({ children }: { children: string }) => <span className="ui-kbd">{children.split('+').map((k, i) => <kbd key={i}>{k}</kbd>)}</span>

/** The user's picture or initials. `as` shows a profile that is still being edited. */
export function Avatar({ size = 28, ref, as }: { size?: number; ref?: Ref<HTMLSpanElement>; as?: { name: string; avatar: string | null } }) {
  const saved = useStore(s => s.settings?.profile), p = as ?? saved, name = p?.name.trim() ?? ''
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => [...w][0]).join('').toUpperCase()
  return (
    <span ref={ref} className="ui-avatar" style={{ width: size, height: size, fontSize: Math.round(size * .38) }} role="img" aria-label={name || 'You'}>
      {p?.avatar ? <img src={p.avatar} alt="" draggable={false} /> : initials || <UserRound size={Math.round(size * .55)} />}
    </span>
  )
}
