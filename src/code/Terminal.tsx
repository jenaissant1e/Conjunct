import { useEffect, useRef } from 'react'
import { ExternalLink, Plus, X } from 'lucide-react'
import { shutTab } from '../panel/state'
import { cx, IconButton } from '../ui'
import { attach, closeTerminal, openPreview, openTerminal, useTerms } from './terms'
import { TERMINAL } from './tabs'
import { useRoot, useWs } from './ws'

export default function TerminalPanel() {
  const { list, active } = useTerms(), root = useRoot(), host = useRef<HTMLDivElement>(null), urls = useWs(s => s.urls)
  const started = useRef(false)
  useEffect(() => { if (!started.current && !useTerms.getState().list.length && root) { started.current = true; void openTerminal(root) } }, [root])
  useEffect(() => (active !== null && host.current ? attach(active, host.current) : undefined), [active])
  const close = (key: number) => { closeTerminal(key); if (!useTerms.getState().list.length) shutTab(TERMINAL) }
  return (
    <section className="cd-terminal" aria-label="Terminal">
      <div className="cd-bar">
        <div className="cd-termtabs" role="tablist" aria-label="Terminals" onKeyDown={e => {
          const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0, i = list.findIndex(t => t.key === active); if (!d || !list[i + d]) return
          e.preventDefault(); useTerms.setState({ active: list[i + d].key })
        }}>
          {list.map(t => (
            <div key={t.key} className={cx('cd-termtab', t.key === active && 'is-active', t.exited !== null && 'is-ended')}>
              <button type="button" role="tab" aria-selected={t.key === active} title={t.cwd} onClick={() => useTerms.setState({ active: t.key })}>{t.name}{t.exited !== null && ' (ended)'}</button>
              <button type="button" className="cd-x" aria-label={`Close ${t.name}`} onClick={() => close(t.key)}><X size={12} /></button>
            </div>
          ))}
        </div>
        <IconButton label="New terminal" size="s" tip="top" disabled={!root} onClick={() => root && void openTerminal(root)}><Plus size={14} /></IconButton>
        <span className="cd-grow" />
        {urls.length > 0 && <button type="button" className="cd-link" onClick={() => openPreview(urls[urls.length - 1])}><ExternalLink size={12} />Preview {urls[urls.length - 1].replace(/^http:\/\/|\/$/g, '')}</button>}
      </div>
      <div ref={host} className="cd-termhost" />
    </section>
  )
}
