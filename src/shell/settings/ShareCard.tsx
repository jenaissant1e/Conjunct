import { useEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { save as saveAs } from '@tauri-apps/plugin-dialog'
import { Copy, Download, Film, ImagePlus, Music, Pause, Play, X } from 'lucide-react'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { Profile, UsageStats } from '../../lib/types'
import { Button, Dialog, IconButton, Spinner, Switch } from '../../ui'
import { type Backdrop, keep, kept, lengthOf, openBackdrop, paint, record } from './cardMedia'
import { type CardParts, drawCard } from './profileCard'

const st = () => useStore.getState()
interface Saved extends CardParts { dim: number }
const DEFAULT: Saved = { picture: true, handle: true, github: true, totals: true, activity: true, dim: .5 }
const load = (): Saved => { try { return { ...DEFAULT, ...JSON.parse(localStorage.getItem('vc-card') ?? '{}') } } catch { return DEFAULT } }

export function ShareCard({ p, u, open, onClose, onGithub }: { p: Profile; u: UsageStats; open: boolean; onClose: () => void; onGithub: () => void }) {
  const [set, setSet] = useState(load), [bg, setBg] = useState<File | null>(null), [music, setMusic] = useState<File | null>(null), [back, setBack] = useState<Backdrop | null>(null), [text, setText] = useState<HTMLCanvasElement | null>(null)
  const [part, setPart] = useState<number | null>(null), [playing, setPlaying] = useState(false), [opening, setOpening] = useState(false)
  const view = useRef<HTMLCanvasElement>(null), pickBg = useRef<HTMLInputElement>(null), pickMusic = useRef<HTMLInputElement>(null), player = useRef<HTMLAudioElement>(null), stop = useRef<AbortController | null>(null), dim = useRef(set.dim); dim.current = set.dim
  const change = (x: Partial<Saved>) => setSet(s => { const n = { ...s, ...x }; localStorage.setItem('vc-card', JSON.stringify(n)); return n })
  useEffect(() => { if (!open) return; void kept('background').then(setBg, () => {}); void kept('music').then(setMusic, () => {}); return () => { stop.current?.abort(); setPlaying(false) } }, [open])
  useEffect(() => {
    if (!open || !bg) { setBack(null); return }
    let live = true, mine: Backdrop | null = null; setOpening(true)
    openBackdrop(bg).then(b => { if (live) { mine = b; setBack(b) } else b.close() }, e => { if (live) { st().toast(e instanceof Error ? e.message : String(e), 'error'); setBg(null); void keep('background', null) } }).finally(() => { if (live) setOpening(false) })
    return () => { live = false; stop.current?.abort(); setBack(null); mine?.close() }
  }, [open, bg])
  const { picture, handle, github, totals, activity } = set
  useEffect(() => { if (!open) return; let live = true; void st().guard(async () => { const c = await drawCard(p, u, { picture, handle, github, totals, activity }, !!back); if (live) setText(c) }); return () => { live = false } }, [open, p, u, picture, handle, github, totals, activity, back])
  useEffect(() => {
    const c = view.current; if (!c || !text) return
    c.width = text.width; c.height = text.height
    const g = c.getContext('2d')!, from = performance.now(); let raf = 0
    const draw = (t: number) => { paint(g, text, back, dim.current, Math.max(0, t - from) / 1000); if (back?.moving) raf = requestAnimationFrame(draw) }
    draw(from); return () => cancelAnimationFrame(raf)
  }, [text, back, set.dim])
  const song = useMemo(() => (music && open ? URL.createObjectURL(music) : ''), [music, open]); useEffect(() => () => { if (song) URL.revokeObjectURL(song) }, [song])
  useEffect(() => { const a = player.current; if (!a) return; if (playing) void a.play().catch(() => setPlaying(false)); else a.pause() }, [playing, song])

  const still = () => new Promise<Blob>((ok, no) => { const c = document.createElement('canvas'); c.width = text!.width; c.height = text!.height; paint(c.getContext('2d')!, text!, back, set.dim, 0); c.toBlob(b => (b ? ok(b) : no(new Error('The card could not be drawn.'))), 'image/png') })
  const copy = () => st().guard(async () => { await navigator.clipboard.write([new ClipboardItem({ 'image/png': still() })]); st().toast('Card copied. Paste it anywhere.', 'ok') })
  const place = (ext: string, name: string) => (isTauri() ? saveAs({ title: 'Save profile card', defaultPath: `conjunct-profile.${ext}`, filters: [{ name, extensions: [ext] }] }) : Promise.resolve(`conjunct-profile.${ext}`))
  const saveImage = () => st().guard(async () => { const path = await place('png', 'PNG picture'); if (!path) return; await api.profileCardSave(path, [...new Uint8Array(await (await still()).arrayBuffer())]); st().toast('Card saved.', 'ok') })
  const saveVideo = () => st().guard(async () => {
    const c = (stop.current = new AbortController()); setPlaying(false); setPart(0)
    try { const { blob, ext } = await record(text!, back, set.dim, music, setPart, c.signal); const path = await place(ext, 'Video'); if (!path) return; await api.profileVideoSave(path, blob); st().toast('Video saved.', 'ok') }
    catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) throw e } finally { setPart(null) }
  })
  const take = (slot: 'background' | 'music', f?: File | null) => { if (f === undefined) return; if (slot === 'background') setBg(f); else { setMusic(f); setPlaying(false) } void keep(slot, f).catch(() => {}) }
  const moves = !!back?.moving || !!music, seconds = Math.round(lengthOf(back, !!music)), busy = part !== null
  const rows: [keyof CardParts, string, boolean][] = [['picture', 'Profile picture', !!p.avatar], ['handle', 'Username', !!p.handle], ['github', 'GitHub', !!p.github], ['totals', 'Totals', true], ['activity', 'Activity of the last year', true]]
  return (
    <Dialog open={open} onClose={onClose} title="Share your profile" width={860} footer={busy
      ? <><span className="pf-rec"><i style={{ width: `${part * 100}%` }} /></span><Button variant="ghost" onClick={() => stop.current?.abort()}>Stop</Button></>
      : <><Button icon={<Copy size={15} />} disabled={!text} onClick={() => void copy()}>Copy image</Button><Button variant={moves ? undefined : 'primary'} icon={<Download size={15} />} disabled={!text} onClick={() => void saveImage()}>Save image</Button>{moves && <Button variant="primary" icon={<Film size={15} />} disabled={!text || opening} onClick={() => void saveVideo()}>Save video ({seconds} s)</Button>}</>}>
      <div className="pf-studio">
        <div className="pf-stage"><canvas ref={view} role="img" aria-label={`Profile card of ${p.name}`} />{(!text || opening) && <span className="pf-stage-wait"><Spinner size={20} label="Drawing the card" /></span>}</div>
        <div className="pf-opts" inert={busy}>
          <h3>Show on the card</h3>
          {rows.map(([k, label, has]) => <div key={k} className="pf-opt"><span>{label}</span>{has ? <Switch label={label} checked={set[k]} onChange={v => change({ [k]: v })} /> : k === 'github' ? <Button size="s" variant="ghost" onClick={onGithub}>Connect</Button> : <small>Not set</small>}</div>)}
          <h3>Background</h3>
          <div className="pf-opt"><Button size="s" icon={<ImagePlus size={14} />} onClick={() => pickBg.current?.click()}>{bg ? 'Change' : 'Picture, GIF or video'}</Button>{bg && <><span className="pf-file" title={bg.name}>{bg.name}</span><IconButton size="s" label="Remove background" onClick={() => take('background', null)}><X size={14} /></IconButton></>}</div>
          {bg && <label className="pf-opt"><span>Darken</span><input type="range" className="sh-range" min={0} max={.9} step={.05} value={set.dim} onChange={e => change({ dim: Number(e.target.value) })} /></label>}
          <h3>Music</h3>
          <div className="pf-opt"><Button size="s" icon={<Music size={14} />} onClick={() => pickMusic.current?.click()}>{music ? 'Change' : 'Add music'}</Button>{music && <><span className="pf-file" title={music.name}>{music.name}</span><IconButton size="s" label={playing ? 'Pause' : 'Listen'} onClick={() => setPlaying(!playing)}>{playing ? <Pause size={14} /> : <Play size={14} />}</IconButton><IconButton size="s" label="Remove music" onClick={() => take('music', null)}><X size={14} /></IconButton></>}</div>
          <p className="sh-muted">{moves ? 'Moving backgrounds and music are saved as a video of up to 15 seconds.' : 'Your files stay on this PC. The card never shows your chats.'}</p>
        </div>
      </div>
      <input ref={pickBg} type="file" accept="image/*,video/*" hidden onChange={e => { take('background', e.target.files?.[0]); e.target.value = '' }} />
      <input ref={pickMusic} type="file" accept="audio/*" hidden onChange={e => { take('music', e.target.files?.[0]); e.target.value = '' }} />
      {song && <audio ref={player} src={song} loop onEnded={() => setPlaying(false)} />}
    </Dialog>
  )
}
