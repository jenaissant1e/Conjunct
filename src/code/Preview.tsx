import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Monitor, Play, RotateCw, Smartphone, Tablet } from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api } from '../lib/api'
import { Button, Empty, IconButton, Segmented } from '../ui'
import * as L from './lib'
import { guard, openTab, save, saved, useRoot, useWs } from './ws'

type Size = 'phone' | 'tablet' | 'full'
const WIDTH: Record<Size, number | null> = { phone: 390, tablet: 820, full: null }
/** Shows a page served by a program running on this PC. */
export default function Preview() {
  const url = useWs(s => s.previewUrl), urls = useWs(s => s.urls), root = useRoot()!, [text, setText] = useState(url ?? ''), [err, setErr] = useState(''), [n, setN] = useState(0), [size, setSize] = useState<Size>(() => saved('preview', 'full')), [cmds, setCmds] = useState<string[]>([])
  const box = useRef<HTMLDivElement>(null), [avail, setAvail] = useState({ w: 800, h: 600 })
  useEffect(() => { setText(url ?? '') }, [url])
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setAvail({ w: el.clientWidth, h: el.clientHeight })); ro.observe(el); return () => ro.disconnect() }, [])
  useEffect(() => { let on = true; setCmds([]); Promise.all([api.fsRead(L.win(L.join(root, 'package.json'))), api.fsList(root)]).then(([f, l]) => { if (on) setCmds(L.startCommands(f.text, l.map(e => e.name))) }, () => {}); return () => { on = false } }, [root])
  const go = (v: string) => { const r = L.previewUrl(v); if ('error' in r) return setErr(r.error); setErr(''); if (r.url === url) setN(n + 1); else useWs.setState({ previewUrl: r.url }) }
  const start = (cmd: string) => { void import('./terms').then(t => { void t.runForPreview(root, cmd); openTab(L.TERMINAL) }) }
  const w = WIDTH[size], pad = w ? 32 : 0, k = w ? Math.min(1, (avail.w - pad) / w) : 1, others = urls.filter(u => u !== url).reverse()
  return (
    <div className="cd-preview">
      <form className="cd-diffbar" onSubmit={e => { e.preventDefault(); go(text) }}>
        <IconButton label="Reload" size="s" disabled={!url} onClick={() => setN(n + 1)}><RotateCw size={14} /></IconButton>
        <input className="cd-url" value={text} placeholder="localhost:5173" aria-label="Address on this PC" aria-invalid={!!err} spellCheck={false} onChange={e => { setText(e.target.value); setErr('') }} onFocus={e => e.target.select()} />
        <Segmented label="Screen size" value={size} onChange={s => { setSize(s); save('preview', s) }} options={[{ value: 'phone', label: '', icon: <Smartphone size={14} aria-label="Phone" /> }, { value: 'tablet', label: '', icon: <Tablet size={14} aria-label="Tablet" /> }, { value: 'full', label: '', icon: <Monitor size={14} aria-label="Full width" /> }]} />
        <IconButton label="Open in your web browser" size="s" disabled={!url} onClick={() => url && void guard(async () => { if (isTauri()) await openUrl(url); else window.open(url, '_blank', 'noopener') })}><ExternalLink size={14} /></IconButton>
      </form>
      {err && <p className="cd-sum is-bad" role="alert">{err}</p>}
      {others.length > 0 && <div className="cd-found"><span>Running now</span>{others.slice(0, 4).map(u => <button type="button" key={u} className="cd-link" onClick={() => go(u)}>{u.replace(/^http:\/\/|\/$/g, '')}</button>)}</div>}
      <div className="cd-frame" ref={box}>
        {url ? <iframe key={`${url}${n}`} src={url} title="Preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" className={w ? 'is-device' : ''}
          style={w ? { width: w, height: (avail.h - pad) / k, transform: `scale(${k})`, left: Math.max(pad / 2, (avail.w - w * k) / 2), top: pad / 2 } : { width: '100%', height: '100%' }} />
          : <Empty icon={<Monitor size={20} />} title="See your page while you build it" body={cmds.length ? 'Start the project. Its address appears here as soon as the terminal prints it.' : 'Start your project in the terminal, or type the address it runs on.'} action={cmds.length ? cmds.map((c, i) => <Button key={c} variant={i ? 'soft' : 'primary'} icon={<Play size={13} />} onClick={() => start(c)}>{c}</Button>) : <Button onClick={() => openTab(L.TERMINAL)}>Open the terminal</Button>} />}
      </div>
    </div>
  )
}
