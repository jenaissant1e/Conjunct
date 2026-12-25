import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { useStore } from '../lib/store'
import { cx, IconButton, Kbd, Popover } from '../ui'
import { useWs } from '../code/ws'
import * as T from '../code/tabs'
import { entries, type Entry } from './entries'
import { useRunningCount } from './running'

function Value({ id }: { id: string }) {
  const git = useWs(s => s.git), n = useRunningCount()
  if (id === T.RUNNING && n) return <span className="pn-value">{n} running</span>
  if (id !== T.CHANGES || !git?.isRepo || !git.files.length) return null
  const add = git.files.reduce((t, f) => t + f.added, 0), del = git.files.reduce((t, f) => t + f.removed, 0)
  return <span className="pn-value pn-nums" aria-label={`${add} lines added, ${del} removed`}><b className="is-add">+{add.toLocaleString()}</b> <b className="is-del">-{del.toLocaleString()}</b></span>
}
const pick = (e: Entry) => useStore.getState().openFile(e.id)
const useEntries = () => { const code = useStore(s => s.space === 'code' && !!s.project); return entries(code) }

function List({ close }: { close: () => void }) {
  const items = useEntries(), box = useRef<HTMLDivElement>(null), [hot, setHot] = useState(-1)
  useEffect(() => { box.current?.focus({ preventScroll: true }) }, [])
  const step = (from: number, d: number) => { let i = from; do i = (i + d + items.length) % items.length; while (items[i] === 'sep'); return i }
  const run = (e?: Entry | 'sep') => { if (!e || e === 'sep') return; close(); pick(e) }
  return (
    <div ref={box} role="menu" aria-label="Open in the panel" tabIndex={-1} className="ui-list pn-menu" aria-activedescendant={hot >= 0 ? `pn-m-${hot}` : undefined} onPointerLeave={() => setHot(-1)} onKeyDown={e => {
      const go = (i: number) => { e.preventDefault(); setHot(i) }
      if (e.key === 'ArrowDown') go(step(hot, 1)); else if (e.key === 'ArrowUp') go(step(hot < 0 ? 0 : hot, -1)); else if (e.key === 'Home') go(step(-1, 1)); else if (e.key === 'End') go(step(0, -1))
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); run(items[hot]) } else if (e.key === 'Tab') { e.preventDefault(); close() }
    }}>
      {items.map((e, i) => e === 'sep' ? <div key={i} role="separator" className="ui-sep" /> : (
        <div key={e.id} id={`pn-m-${i}`} role="menuitem" className={cx('ui-item', i === hot && 'is-hot')} onPointerMove={() => hot !== i && setHot(i)} onClick={() => run(e)}>
          <span className="ui-item-icon"><e.Icon size={15} aria-hidden /></span><span className="ui-item-label">{e.label}<Value id={e.id} /></span>{e.keys && <Kbd>{e.keys}</Kbd>}
        </div>))}
    </div>
  )
}
export const PlusMenu = () => <Popover className="pn-pop" trigger={<IconButton label="Open a tab" size="s" aria-haspopup="menu"><Plus size={16} /></IconButton>}>{close => <List close={close} />}</Popover>

/** The panel without tabs. */
export function Launcher() {
  const items = useEntries()
  return <div className="pn-empty"><div>{items.map((e, i) => e === 'sep' ? <i key={i} /> : <button key={e.id} type="button" onClick={() => pick(e)}><e.Icon size={16} aria-hidden /><span>{e.label}<Value id={e.id} /></span>{e.keys && <Kbd>{e.keys}</Kbd>}</button>)}</div></div>
}
