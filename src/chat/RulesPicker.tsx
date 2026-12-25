import { useCallback, useEffect, useRef, useState } from 'react'
import { FileText, Globe, ScrollText, TriangleAlert } from 'lucide-react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { ProviderId, RulesReport } from '../lib/types'
import { cx, Popover } from '../ui'
import { openWeb } from '../shell/state'
import { fsTouchesRoot, groupRules, isWebRule, ruleStatusText, showRulesButton } from './logic/composerControls'

function RulesList({ report, provider, close }: { report: RulesReport; provider: ProviderId; close: () => void }) {
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const t = requestAnimationFrame(() => {
      const el = listRef.current
      if (!el) return
      ;(el.querySelector<HTMLElement>('[data-pop-row]') ?? el).focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(t)
  }, [])
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') { e.preventDefault(); close(); return }
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-pop-row]') ?? [])]
    if (!rows.length) return
    const i = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); rows[(i + 1) % rows.length].focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); rows[(i <= 0 ? rows.length : i) - 1].focus() }
    else if (e.key === 'Home') { e.preventDefault(); rows[0].focus() }
    else if (e.key === 'End') { e.preventDefault(); rows[rows.length - 1].focus() }
  }
  const openPath = (path: string) => { close(); useStore.getState().openFile(path) }
  // The editor only opens what is inside the folder, so the others are shown where they are.
  const show = (f: RulesReport['files'][number]) => {
    if (!f.outside) return openPath(f.path)
    close(); void useStore.getState().guard(() => (isWebRule(f.path) ? openWeb(f.path) : api.revealPath(f.path)))
  }
  const { here, outside } = groupRules(report.files)
  const row = (f: RulesReport['files'][number]) => (
    <button key={f.path} type="button" data-pop-row className="ch-opt ch-rule-row" onClick={() => show(f)}>
      {isWebRule(f.path) ? <Globe size={15} aria-hidden /> : <FileText size={15} aria-hidden />}
      <span><b>{f.rel}</b><small>{ruleStatusText(f, provider)}</small></span>
    </button>
  )
  return (
    <div ref={listRef} className="ui-list" tabIndex={-1} onKeyDown={onKeyDown}>
      {report.warnings.map((w, i) => w.path ? (
        <button key={`${w.path}-${i}`} type="button" data-pop-row className="ch-rules-warn is-clickable" onClick={() => openPath(w.path)}>
          <TriangleAlert size={15} aria-hidden />
          <span><b>{w.rel || 'Config warning'}</b><small>{w.message}</small></span>
        </button>
      ) : (
        <div key={i} className="ch-rules-warn" role="alert">
          <TriangleAlert size={15} aria-hidden />
          <span><b>{w.rel || 'Config warning'}</b><small>{w.message}</small></span>
        </div>
      ))}
      {here.map(row)}
      {outside.length > 0 && <div className="ch-models-group">From outside this folder</div>}
      {outside.map(row)}
    </div>
  )
}

export function RulesPicker({ root, provider }: { root: string; provider: ProviderId }) {
  const scopeKey = `${root}\0${provider}`
  const [state, setState] = useState<{ scopeKey: string; report: RulesReport | null }>({ scopeKey: '', report: null })
  const [open, setOpen] = useState(false)
  const seq = useRef(0), mounted = useRef(true), knownPaths = useRef<string[]>([])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setOpen(false); knownPaths.current = [] }, [root, provider])

  const refresh = useCallback(async () => {
    const id = ++seq.current
    try {
      const next = await api.rulesList(root, provider)
      if (!mounted.current || id !== seq.current) return
      knownPaths.current = [...next.files.map(f => f.path), ...next.warnings.map(w => w.path)]
      setState({ scopeKey, report: next })
    } catch { /* keep last known rules report for this scope */ }
  }, [scopeKey, root, provider])

  useEffect(() => {
    void refresh()
    let on = true, offFs: (() => void) | undefined, offTurn: (() => void) | undefined
    events.fs(e => { if (fsTouchesRoot(e, root, knownPaths.current)) void refresh() }).then(f => { if (on) offFs = f; else f() }, () => {})
    events.turn(e => { if (e.type === 'end') void refresh() }).then(f => { if (on) offTurn = f; else f() }, () => {})
    const onFocus = () => void refresh()
    addEventListener('focus', onFocus)
    return () => { on = false; offFs?.(); offTurn?.(); removeEventListener('focus', onFocus) }
  }, [root, refresh])

  const report = state.scopeKey === scopeKey ? state.report : null
  const visible = showRulesButton({ code: true, root, report })
  useEffect(() => { if (!visible && open) setOpen(false) }, [visible, open])
  if (!visible || !report) return null

  const { files, warnings } = report
  const fLabel = `${files.length} ${files.length === 1 ? 'file' : 'files'}`
  const wLabel = warnings.length ? `, ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}` : ''
  const aria = `Project rules: ${fLabel}${wLabel}`
  const tip = `Project rules (${files.length ? fLabel : 'none'}${wLabel})`

  return (
    <Popover side="top" className="ch-rules-pop" label="Project rules" open={open} onOpenChange={o => { setOpen(o); if (o) void refresh() }} trigger={
      <button type="button" className={cx('ch-tool-btn', warnings.length > 0 && 'is-warn')} aria-label={aria} title={tip}
        onKeyDown={e => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setOpen(true); void refresh() } }}>
        <ScrollText size={14} aria-hidden />
        <span className="ch-hide-tight">Rules</span>
        <span className="ch-hide-tight ch-num">{files.length}</span>
      </button>
    }>
      {close => <RulesList report={report} provider={provider} close={close} />}
    </Popover>
  )
}
