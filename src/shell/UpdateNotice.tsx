import { Sparkles, X } from 'lucide-react'
import { Button, IconButton } from '../ui'
import { hideNotice, installUpdate, useNotice, useUpdate } from './update'

/** Tells once that a newer version is out, with what is new in it. */
export function UpdateNotice() {
  const { found, state, progress } = useUpdate(), hidden = useNotice(s => s.hidden), loading = state === 'loading'
  if (!found || (hidden === found.version && !loading)) return null
  const lines = found.notes.split('\n').map(l => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]/g, '').trim()).filter(l => l && !/^https?:/.test(l)).slice(0, 5)
  return (
    <aside className="sh-news" role="status" aria-label={`Conjunct ${found.version} is available`}>
      <header><Sparkles size={15} aria-hidden /><b>Conjunct {found.version} is here</b><IconButton size="s" label="Later" disabled={loading} onClick={() => hideNotice(found.version)}><X size={14} /></IconButton></header>
      {lines.length > 0 && <ul>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
      {loading ? <div className="sh-news-bar" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Downloading"><i style={{ transform: `scaleX(${progress})` }} /></div> : <footer><Button size="s" variant="ghost" onClick={() => hideNotice(found.version)}>Later</Button><Button size="s" variant="primary" onClick={() => void installUpdate()}>Update now</Button></footer>}
    </aside>
  )
}
