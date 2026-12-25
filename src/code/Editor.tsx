import { useEffect, useRef, useState } from 'react'
import { convertFileSrc, isTauri } from '@tauri-apps/api/core'
import { FileQuestion, FileWarning, ImageOff } from 'lucide-react'
import { useStore } from '../lib/store'
import { Button, cx, Empty, Spinner } from '../ui'
import { Compare } from './DiffView'
import * as docs from './docs'
import * as L from './lib'
import { reveal, setFlag, useWs } from './ws'

/** Hosts the single CodeMirror view and the messages around it. `path` is null while another kind of tab is in front. */
export default function Editor({ path, onClose }: { path: string | null; onClose: (p: string) => void }) {
  const host = useRef<HTMLDivElement>(null), flag = useWs(s => (path ? s.flags[L.norm(path)] : undefined)), line = useStore(s => s.revealLine), [source, setSource] = useState<Set<string>>(new Set()), [compare, setCompare] = useState(false), fresh = useRef(true)
  const image = !!path && L.isImage(path) && !source.has(path)
  useEffect(() => { docs.mount(host.current!); return docs.unmount }, [])
  useEffect(() => {
    setCompare(false)
    if (!path || image) return docs.hide()
    let on = true
    const focus = !fresh.current; fresh.current = false
    void docs.load(path).then(() => { if (!on) return; const at = useStore.getState().revealLine; docs.show(path, at, focus); if (at !== null) useStore.setState({ revealLine: null }) })
    return () => { on = false }
  }, [path, image])
  // The same file opened again at another line.
  useEffect(() => { if (path && !image && line !== null && flag?.state === 'ready') { docs.show(path, line, true); useStore.setState({ revealLine: null }) } }, [line])

  const ready = flag?.state === 'ready' && !image, both = compare && path ? docs.theirs(path) : null
  let cover: React.ReactNode = null
  if (path && image) cover = <Picture key={path} path={path} onSource={L.isSvg(path) ? () => setSource(new Set(source).add(path)) : undefined} />
  else if (path && (!flag || flag.state === 'loading')) cover = <div className="cd-center cd-late"><Spinner label="Opening the file" /></div>
  else if (path && flag?.state === 'binary') cover = <Empty icon={<FileQuestion size={20} />} title="This is not a text file" body={`${L.base(path)} cannot be shown here. Open its folder to use another app.`} action={<Button onClick={() => void reveal(path)}>Show in File Explorer</Button>} />
  else if (path && flag?.state === 'error') cover = <Empty icon={<FileWarning size={20} />} title="This file could not be opened" body={flag.error ?? ''} action={<><Button onClick={() => { setFlag(path, { state: 'loading' }); void docs.load(path).then(() => docs.show(path, null, true)) }}>Try again</Button><Button variant="ghost" onClick={() => onClose(path)}>Close</Button></>} />
  return (
    <div className="cd-editor">
      {path && ready && flag.disk === 'changed' && <div className="cd-banner" role="alert"><span>This file changed on disk while you were editing it.</span><span className="cd-grow" />
        <Button size="s" variant="ghost" onClick={() => setCompare(!compare)}>{compare ? 'Back to my version' : 'Compare'}</Button><Button size="s" onClick={() => { setCompare(false); docs.resolve(path, false) }}>Use the version on disk</Button><Button size="s" variant="primary" onClick={() => { setCompare(false); docs.resolve(path, true) }}>Keep mine</Button></div>}
      {path && ready && flag.disk === 'gone' && <div className="cd-banner" role="alert"><span>This file was moved or deleted.</span><span className="cd-grow" /><Button size="s" onClick={() => void docs.saveDoc(path)}>Save it again</Button><Button size="s" variant="ghost" onClick={() => onClose(path)}>Close</Button></div>}
      {path && ready && flag.readOnly && <div className="cd-banner is-calm"><span>This file is very large. You see the first part, and it cannot be edited here.</span><span className="cd-grow" /><Button size="s" variant="ghost" onClick={() => void reveal(path)}>Show in File Explorer</Button></div>}
      {both && <Compare name={path!} oldText={both.disk} newText={both.mine} tools={<span className="cd-dir">On disk, compared with yours</span>} />}
      <div ref={host} className={cx('cd-cm', (!ready || both) && 'is-off')} />
      {cover}
    </div>
  )
}
function Picture({ path, onSource }: { path: string; onSource?: () => void }) {
  const [bad, setBad] = useState(!isTauri()), [size, setSize] = useState(''), tick = useWs(s => s.gitTick)
  if (bad) return <Empty icon={<ImageOff size={20} />} title="This picture cannot be shown here" body={L.base(path)} action={<><Button onClick={() => void reveal(path)}>Show in File Explorer</Button>{onSource && <Button variant="ghost" onClick={onSource}>View as code</Button>}</>} />
  return (
    <figure className="cd-picture">
      <div><img src={`${convertFileSrc(L.win(path))}?v=${tick}`} alt={L.base(path)} draggable={false} onError={() => setBad(true)} onLoad={e => setSize(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} /></div>
      <figcaption>{L.base(path)}{size && `, ${size}`}{onSource && <button type="button" className="cd-link" onClick={onSource}>View as code</button>}</figcaption>
    </figure>
  )
}
