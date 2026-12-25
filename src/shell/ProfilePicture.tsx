import { useEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { Button, Dialog, Spinner } from '../ui'
const VIEW = 264, OUT = 256, MAX_ZOOM = 5
interface P { x: number; y: number; z: number }
/** Position and zoom a picture inside a round frame, then hand back a 256 px square data URL. */
export function CropDialog({ file, onClose, onDone }: { file: File | null; onClose: () => void; onDone: (url: string) => void }) {
  const [img, setImg] = useState<HTMLImageElement | null>(null), [err, setErr] = useState(''), [p, setP] = useState<P>({ x: 0, y: 0, z: 1 }), stage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setImg(null); setErr(''); setP({ x: 0, y: 0, z: 1 })
    if (!file) return
    const url = URL.createObjectURL(file), i = new Image(); let live = true
    i.onload = () => { if (!live) return; if (i.naturalWidth) setImg(i); else setErr('That picture has no size. Choose another one.') }
    i.onerror = () => live && setErr('That file is not a picture this app can open. Use a JPG, PNG, WebP or GIF.')
    i.src = url
    return () => { live = false; URL.revokeObjectURL(url) }
  }, [file])
  const base = img ? VIEW / Math.min(img.naturalWidth, img.naturalHeight) : 1
  const fit = (n: P): P => { if (!img) return n; const z = Math.max(1, Math.min(MAX_ZOOM, n.z)), mx = (img.naturalWidth * base * z - VIEW) / 2, my = (img.naturalHeight * base * z - VIEW) / 2; return { z, x: Math.max(-mx, Math.min(mx, n.x)), y: Math.max(-my, Math.min(my, n.y)) } }
  const zoom = (z: number) => setP(o => { const n = Math.max(1, Math.min(MAX_ZOOM, z)); return fit({ z: n, x: o.x * n / o.z, y: o.y * n / o.z }) })
  useEffect(() => {
    const el = stage.current; if (!el || !img) return
    const wheel = (e: WheelEvent) => { e.preventDefault(); setP(o => { const n = Math.max(1, Math.min(MAX_ZOOM, o.z * Math.exp(-e.deltaY / 500))); return fit({ z: n, x: o.x * n / o.z, y: o.y * n / o.z }) }) }
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel)
  }, [img])
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget, x0 = e.clientX - p.x, y0 = e.clientY - p.y; el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => setP(o => fit({ ...o, x: ev.clientX - x0, y: ev.clientY - y0 })), up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('lostpointercapture', up) }
    el.addEventListener('pointermove', move); el.addEventListener('lostpointercapture', up)
  }
  const done = () => {
    if (!img) return
    const c = document.createElement('canvas'); c.width = c.height = OUT
    const g = c.getContext('2d'); if (!g) return setErr('The picture could not be saved. Try a smaller one.')
    const k = OUT / VIEW * base * p.z, w = img.naturalWidth * k, h = img.naturalHeight * k
    g.imageSmoothingQuality = 'high'; g.drawImage(img, OUT / 2 + p.x * OUT / VIEW - w / 2, OUT / 2 + p.y * OUT / VIEW - h / 2, w, h)
    onDone(c.toDataURL('image/webp', .9))
  }
  return (
    <Dialog open={!!file} onClose={onClose} title="Position your picture" width={340} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!img} onClick={done}>Use picture</Button></>}>
      {err ? <p className="ui-dialog-text" role="alert">{err}</p> : (
        <div className="sh-crop">
          <div ref={stage} className="sh-crop-stage" style={{ width: VIEW, height: VIEW }} tabIndex={0} role="group" aria-label="Drag to move the picture, or use the arrow keys" onPointerDown={drag}
            onKeyDown={e => { const d = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key]; if (d) { e.preventDefault(); setP(o => fit({ ...o, x: o.x + d[0], y: o.y + d[1] })) } if (e.key === '+' || e.key === '=') zoom(p.z * 1.15); if (e.key === '-') zoom(p.z / 1.15) }}>
            {img ? <img src={img.src} alt="" draggable={false} style={{ width: img.naturalWidth * base, height: img.naturalHeight * base, transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px) scale(${p.z})` }} /> : <Spinner size={20} label="Opening the picture" />}
            <span className="sh-crop-ring" aria-hidden />
          </div>
          <div className="sh-crop-zoom"><Minus size={14} /><input type="range" className="sh-range" aria-label="Zoom" min={1} max={MAX_ZOOM} step={.01} value={p.z} disabled={!img} onChange={e => zoom(Number(e.target.value))} /><Plus size={14} /></div>
          <p className="sh-muted">Drag to move. Scroll to zoom.</p>
        </div>
      )}
    </Dialog>
  )
}
