import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Eye, Search, Star } from 'lucide-react'
import { useStore } from '../lib/store'
import type { Model } from '../lib/types'
import { Button, cx, Dialog, Logo, LogoTile, Popover } from '../ui'
import { EffortSlider } from './EffortSlider'
import { focusComposer } from './local'
import { compact } from './logic/parts'
import { effortLabel, groupModels, SOURCE } from './logic/models'

/** Search, arrows, Enter; Ctrl+D stars the highlighted AI. */
export function ModelList({ value, onPick, exclude, visionOnly = false, footer = false }: { value: string | null; onPick: (m: Model) => void; exclude?: string[]; visionOnly?: boolean; footer?: boolean }) {
  const models = useStore(s => s.models), settings = useStore(s => s.settings), effort = useStore(s => s.effort)
  const [q, setQ] = useState(''), [hot, setHot] = useState<string | null>(value), input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null)
  // The order is fixed while the list is open: starring a row must not move it from under the pointer.
  const [favs] = useState(() => settings?.favorites ?? [])
  const groups = useMemo(() => groupModels(models.filter(m => !exclude?.includes(m.key) && (!visionOnly || m.vision)), favs, q), [models, favs, q, exclude, visionOnly])
  const flat = useMemo(() => groups.flatMap(g => g.models), [groups])
  const at = Math.max(0, flat.findIndex(m => m.key === hot)), cur = flat[at], chosen = models.find(m => m.key === value)
  const scroll = (key: string, block: ScrollLogicalPosition) => list.current?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block })
  useEffect(() => { const t = requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); if (value) scroll(value, 'center') }); return () => cancelAnimationFrame(t) }, [])
  const go = (i: number) => { const m = flat[Math.max(0, Math.min(flat.length - 1, i))]; if (m) { setHot(m.key); scroll(m.key, 'nearest') } }
  const star = (m: Model) => { const f = settings?.favorites ?? []; void useStore.getState().patchSettings({ favorites: f.includes(m.key) ? f.filter(k => k !== m.key) : [...f, m.key] }) }
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); go(at + 1) } else if (e.key === 'ArrowUp') { e.preventDefault(); go(at - 1) }
    else if (e.key === 'PageDown') { e.preventDefault(); go(at + 8) } else if (e.key === 'PageUp') { e.preventDefault(); go(at - 8) }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (cur) onPick(cur) }
    else if (e.key.toLowerCase() === 'd' && e.ctrlKey) { e.preventDefault(); if (cur) star(cur) }
  }
  return (
    <div className="ch-models">
      <div className="ch-models-search"><Search size={15} aria-hidden /><input ref={input} data-autofocus value={q} placeholder="Search AIs" aria-label="Search AIs" role="combobox" aria-expanded aria-controls="ch-models-list" aria-activedescendant={cur ? `ch-m-${cur.key}` : undefined} spellCheck={false} onChange={e => { setQ(e.target.value); setHot(null); list.current?.scrollTo(0, 0) }} onKeyDown={key} /></div>
      <div className="ch-models-list" id="ch-models-list" role="listbox" aria-label="AIs" ref={list}>
        {groups.map(g => (
          <div key={g.id} role="group" aria-label={g.label}>
            <div className="ch-models-group">{g.label}</div>
            {g.models.map(m => {
              const fav = settings?.favorites.includes(m.key)
              return (
                <div key={m.key} id={`ch-m-${m.key}`} data-key={m.key} role="option" aria-selected={m.key === value} className={cx('ch-model', m === cur && 'is-hot')} onPointerMove={() => m.key !== hot && setHot(m.key)} onClick={() => onPick(m)}>
                  <Logo brand={m.brand} size={18} />
                  <span className="ch-model-name">{m.name}</span>
                  <span className="ch-model-info">{m.free && <b>Free</b>}{m.vision && <span title="Can see pictures"><Eye size={13} aria-label="Can see pictures" /></span>}{m.context ? <span title={`Remembers up to ${m.context.toLocaleString()} tokens`}>{compact(m.context)}</span> : null}<span className="ch-model-src">{SOURCE[m.provider]}</span></span>
                  <button type="button" tabIndex={-1} className={cx('ch-star', fav && 'is-on')} aria-label={fav ? `Remove ${m.name} from favourites` : `Add ${m.name} to favourites`} aria-pressed={!!fav} onClick={e => { e.stopPropagation(); star(m) }}><Star size={14} /></button>
                  <span className="ch-model-check">{m.key === value && <Check size={14} aria-hidden />}</span>
                </div>
              )
            })}
          </div>
        ))}
        {!flat.length && <p className="ch-models-none">{models.length ? 'No AI matches that.' : 'No AI is ready yet. Open Connections to check.'}</p>}
      </div>
      {footer && chosen && chosen.efforts.length > 0 && <div className="ch-models-foot"><EffortSlider key={chosen.key} brand={chosen.brand} efforts={chosen.efforts} value={effort ?? chosen.defaultEffort ?? chosen.efforts[0]} onChange={e => useStore.getState().selectModel(chosen.key, e)} /></div>}
    </div>
  )
}

/** The composer's button; also opens from Ctrl+M through the store. */
export function ModelPicker(p: { visionOnly?: boolean }) { return <><AiPicker {...p} /><EffortPicker /></> }

/** Its own button, so changing how hard the AI thinks is one click away. */
function EffortPicker() {
  const model = useStore(s => s.models.find(m => m.key === s.modelKey)), effort = useStore(s => s.effort)
  if (!model || !model.efforts.length) return null
  const now = effort ?? model.defaultEffort ?? model.efforts[0]
  return (
    <Popover align="end" side="top" className="ef-pop" label="Thinking level" trigger={<button type="button" className="ch-pick ch-pick-think" aria-label={`Thinking: ${effortLabel(now)}. Change`} title="How hard it thinks"><span className="ch-pick-effort">{effortLabel(now)}</span><ChevronDown size={13} aria-hidden /></button>}>
      <EffortSlider key={model.key} brand={model.brand} autoFocus efforts={model.efforts} value={now} onChange={e => useStore.getState().selectModel(model.key, e)} />
    </Popover>
  )
}

function AiPicker({ visionOnly }: { visionOnly?: boolean }) {
  const open = useStore(s => s.modelPickerOpen), key = useStore(s => s.modelKey), model = useStore(s => s.models.find(m => m.key === s.modelKey))
  const set = (o: boolean) => useStore.setState({ modelPickerOpen: o })
  return (
    <Popover open={open} onOpenChange={set} align="end" side="top" className="ch-models-pop" label="Choose an AI" trigger={
      <button type="button" className="ch-pick" aria-label={model ? `AI: ${model.name}. Change` : 'Choose an AI'} title="Change AI (Ctrl+M)">
        {model ? <><LogoTile brand={model.brand} size={22} /><span className="ch-pick-name">{model.name}</span></> : <span className="ch-pick-name">Choose an AI</span>}<ChevronDown size={13} aria-hidden />
      </button>}>
      {close => <ModelList value={key} visionOnly={visionOnly} footer onPick={m => { if (m.key !== key) useStore.getState().selectModel(m.key); close(); focusComposer() }} />}
    </Popover>
  )
}

/** One-off choice (retry with, second opinion, compare) that leaves the composer's AI alone. */
export function ModelDialog({ open, title, body, exclude, onPick, onClose }: { open: boolean; title: string; body?: string; exclude?: string[]; onPick: (m: Model) => void; onClose: () => void }) {
  return <Dialog open={open} onClose={onClose} title={title} width={460} footer={<Button variant="ghost" onClick={onClose}>Cancel</Button>}>{body && <p className="ui-dialog-text ch-models-body">{body}</p>}<div className="ch-models-box"><ModelList value={null} exclude={exclude} onPick={m => { onClose(); onPick(m) }} /></div></Dialog>
}
