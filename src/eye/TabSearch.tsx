import { ChevronDown, History, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cx, IconButton, Popover } from '../ui'
import { hostOf } from '../tools/ext'
import { findTabs, isOwn, OWN } from './logic'
import { SiteIcon, TabIcon } from './parts'
import { reopenAt, useEye } from './store'

/** Every open tab in one list, with the ones closed lately below. */
export function TabSearch() {
  const open = useEye(s => s.searching), tabs = useEye(s => s.tabs), active = useEye(s => s.active), closed = useEye(s => s.closed), [q, setQ] = useState(''), [hot, setHot] = useState(0)
  const set = (searching: boolean) => useEye.setState({ searching })
  useEffect(() => { if (open) { setQ(''); setHot(0) } }, [open])
  useEffect(() => () => set(false), [])
  const here = findTabs(tabs.map(t => ({ ...t, title: isOwn(t.url) ? OWN[t.url] : t.title || (t.url ? hostOf(t.url) : t.private ? 'Private tab' : 'New tab') })), q), gone = findTabs(closed.map((c, key) => ({ ...c, key })).reverse(), q).slice(0, q ? 8 : 4)
  const rows = [...here.map(t => ({ id: `t${t.key}`, title: t.title, url: t.url, on: t.key === active, icon: <TabIcon t={t} />, go: () => useEye.setState({ active: t.key }) })), ...gone.map(c => ({ id: `c${c.key}`, title: c.title || hostOf(c.url), url: c.url, on: false, icon: <SiteIcon url={c.url} size={15} />, go: () => reopenAt(c.key) }))], at = Math.min(hot, rows.length - 1)
  useEffect(() => { document.getElementById(`ey-ts-${at}`)?.scrollIntoView({ block: 'nearest' }) }, [at])
  const go = (i: number) => { const r = rows[i]; if (!r) return; set(false); r.go() }
  const key = (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (d && rows.length) { e.preventDefault(); setHot((at + d + rows.length) % rows.length) } else if (e.key === 'Enter') { e.preventDefault(); go(at) }
  }
  return (
    <Popover open={open} onOpenChange={set} align="end" label="Search tabs" className="ey-ts" trigger={<IconButton label="Search tabs (Ctrl+Shift+A)" size="s"><ChevronDown size={16} /></IconButton>}>
      <label className="ey-ts-q"><Search size={15} aria-hidden /><input autoFocus value={q} placeholder="Search tabs" aria-label="Search tabs" role="combobox" aria-expanded aria-controls="ey-ts-list" aria-activedescendant={rows.length ? `ey-ts-${at}` : undefined} spellCheck={false} onChange={e => { setQ(e.target.value); setHot(0) }} onKeyDown={key} /></label>
      <div className="ey-ts-list" id="ey-ts-list" role="listbox" aria-label="Tabs">
        {rows.map((r, i) => <div key={r.id} role="presentation">
          {i === here.length && <h4><History size={12} aria-hidden />Recently closed</h4>}
          <button type="button" id={`ey-ts-${i}`} role="option" aria-selected={i === at} tabIndex={-1} className={cx(i === at && 'is-hot')} onPointerMove={() => i !== at && setHot(i)} onClick={() => go(i)}>{r.icon}<span>{r.title}</span><small>{r.on ? 'Current tab' : r.url && !isOwn(r.url) ? hostOf(r.url) : ''}</small></button>
        </div>)}
        {!rows.length && <p className="ey-dim">No tab matches.</p>}
      </div>
    </Popover>
  )
}
