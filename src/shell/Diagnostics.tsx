import { useEffect, useState } from 'react'
import { all } from '../lib/lru'
import { api } from '../lib/api'
import { windows } from '../lib/meter'
import type { MemoryUse } from '../lib/types'

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`
const heap = (): number | undefined => { const m: unknown = Reflect.get(performance, 'memory'), n: unknown = m && typeof m === 'object' ? Reflect.get(m, 'usedJSHeapSize') : undefined; return typeof n === 'number' ? n : undefined }
/** Memory at a glance. Only in development builds; Ctrl+Alt+D shows and hides it. */
export default function Diagnostics() {
  const [open, setOpen] = useState(false), [use, setUse] = useState<MemoryUse | null>(null), [, tick] = useState(0)
  useEffect(() => { const key = (e: KeyboardEvent) => { if (e.ctrlKey && e.altKey && e.code === 'KeyD') { e.preventDefault(); setOpen(o => !o) } }; addEventListener('keydown', key); return () => removeEventListener('keydown', key) }, [])
  useEffect(() => {
    if (!open) return
    let on = true; const look = () => { tick(n => n + 1); api.memoryUse().then(u => on && setUse(u), () => on && setUse(null)) }
    look(); const t = setInterval(look, 2000); return () => { on = false; clearInterval(t) }
  }, [open])
  if (!open) return null
  const js = heap()
  const rows: [string, string][] = [
    ['App process', use ? mb(use.app) : 'not available'], ['App and its web view', use ? mb(use.total) : 'not available'], ['JavaScript heap', js === undefined ? 'not available' : mb(js)],
    ...[...windows].map(([id, w]): [string, string] => [`Messages on the page (${id.slice(0, 6)})`, `${w.built} of ${w.all}`]),
    ...[...all].map((c): [string, string] => [`Cache: ${c.name}`, `${c.size} of ${c.max}${c.maxBytes === undefined ? '' : `, ${mb(c.bytes)} of ${mb(c.maxBytes)}`}`]),
  ]
  return <aside className="sh-diag" aria-label="Diagnostics"><table><tbody>{rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table></aside>
}
