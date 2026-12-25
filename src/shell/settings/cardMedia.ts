// The user's own background and music for the profile card. Files stay on this PC: they are kept in the app's own browser storage.
import { BG } from './profileCard'

export const MAX_SECONDS = 15, MAX_FILE = 200 * 1024 * 1024
const db = () => new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open('conjunct-card', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
type Slot = 'background' | 'music'
export async function keep(slot: Slot, file: File | null) { const d = await db(); await new Promise<void>((ok, no) => { const t = d.transaction('files', 'readwrite'), s = t.objectStore('files'); file ? s.put(file, slot) : s.delete(slot); t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error) }); d.close() }
export async function kept(slot: Slot): Promise<File | null> { const d = await db(); const f = await new Promise<File | null>((ok, no) => { const r = d.transaction('files').objectStore('files').get(slot); r.onsuccess = () => ok(r.result ?? null); r.onerror = () => no(r.error) }); d.close(); return f }

type Picture = ImageBitmap | HTMLVideoElement
export interface Backdrop { moving: boolean; seconds: number; video?: HTMLVideoElement; /** The picture for a moment, in seconds. */ at(t: number): Picture; close(): void }

const WIDE = 640, FRAMES = 150
async function animation(file: File): Promise<Backdrop | null> {
  if (typeof ImageDecoder === 'undefined' || !/gif|webp|png|avif/.test(file.type) || !(await ImageDecoder.isTypeSupported(file.type))) return null
  const d = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type }); await d.tracks.ready
  const n = Math.min(FRAMES, d.tracks.selectedTrack?.frameCount ?? 1)
  if (n < 2) { d.close(); return null }
  const list: { pic: ImageBitmap; end: number }[] = []; let end = 0
  for (let i = 0; i < n && end < MAX_SECONDS; i++) {
    const { image } = await d.decode({ frameIndex: i }), long = image.displayWidth > WIDE
    end += Math.max(.02, (image.duration ?? 100_000) / 1e6)
    list.push({ pic: await createImageBitmap(image, long ? { resizeWidth: WIDE, resizeQuality: 'high' } : {}), end }); image.close()
  }
  d.close()
  return { moving: true, seconds: end, at: t => (list.find(f => t % end < f.end) ?? list[0]).pic, close: () => list.forEach(f => f.pic.close()) }
}
async function film(file: File): Promise<Backdrop> {
  const v = document.createElement('video'), url = URL.createObjectURL(file)
  Object.assign(v, { src: url, muted: true, loop: true, playsInline: true, preload: 'auto' })
  await new Promise<void>((ok, no) => { v.onloadeddata = () => ok(); v.onerror = () => no(new Error('This video can\'t be played here. Try an MP4 or WebM file.')) }).catch(e => { URL.revokeObjectURL(url); throw e })
  await v.play().catch(() => {})
  return { moving: true, seconds: Number.isFinite(v.duration) ? v.duration : MAX_SECONDS, video: v, at: () => v, close: () => { v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url) } }
}
export async function openBackdrop(file: File): Promise<Backdrop> {
  if (file.size > MAX_FILE) throw new Error('This file is too large. The limit is 200 MB.')
  if (file.type.startsWith('video/')) return film(file)
  const moving = await animation(file).catch(() => null); if (moving) return moving
  const pic = await createImageBitmap(file).catch(() => { throw new Error('This picture can\'t be opened. Try a PNG, JPG, GIF or WebP file.') })
  return { moving: false, seconds: 0, at: () => pic, close: () => pic.close() }
}

/** Background, darkening, then the text. The background always fills the card and keeps its shape. */
export function paint(g: CanvasRenderingContext2D, text: HTMLCanvasElement, back: Backdrop | null, dim: number, t: number) {
  const { width: W, height: H } = g.canvas
  g.fillStyle = BG; g.fillRect(0, 0, W, H)
  if (back) {
    const p = back.at(t), w = p instanceof HTMLVideoElement ? p.videoWidth : p.width, h = p instanceof HTMLVideoElement ? p.videoHeight : p.height, k = Math.max(W / w, H / h)
    if (w && h) g.drawImage(p, (W - w * k) / 2, (H - h * k) / 2, w * k, h * k)
    g.fillStyle = `rgb(8 9 13 / ${dim})`; g.fillRect(0, 0, W, H)
  }
  g.drawImage(text, 0, 0)
}

export const lengthOf = (back: Backdrop | null, music: boolean) => {
  if (!back?.moving) return music ? MAX_SECONDS : 0
  if (back.seconds >= MAX_SECONDS || music) return MAX_SECONDS
  return Math.min(MAX_SECONDS, back.seconds * Math.max(1, Math.ceil(4 / back.seconds))) // short loops run a few times
}
const KINDS = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
/** Records the card as it plays, with the music or, without music, the video's own sound. */
export async function record(text: HTMLCanvasElement, back: Backdrop | null, dim: number, music: File | null, tell: (part: number) => void, stop: AbortSignal): Promise<{ blob: Blob; ext: 'mp4' | 'webm' }> {
  const type = KINDS.find(k => MediaRecorder.isTypeSupported(k)); if (!type) throw new Error('This PC can\'t record a video of the card.')
  const c = document.createElement('canvas'); c.width = text.width; c.height = text.height
  const g = c.getContext('2d')!, sound = new AudioContext(), out = sound.createMediaStreamDestination(), stream = c.captureStream(30), seconds = lengthOf(back, !!music), v = back?.video
  let source: AudioBufferSourceNode | null = null, timer = 0, copy: HTMLVideoElement | null = null
  try {
    await sound.resume()
    const vol = sound.createGain(); vol.connect(out)
    if (music) { source = sound.createBufferSource(); source.buffer = await sound.decodeAudioData(await music.arrayBuffer()).catch(() => { throw new Error('This music can\'t be played here. Try an MP3, M4A, WAV or OGG file.') }); source.loop = true; source.connect(vol) }
    else if (v) { // a second player, because a video that once went into a sound graph stays there
      copy = document.createElement('video'); copy.src = v.src; copy.loop = true; await copy.play().catch(() => {}); sound.createMediaElementSource(copy).connect(vol); copy.currentTime = 0
    }
    if (source || copy) stream.addTrack(out.stream.getAudioTracks()[0])
    if (v) { v.currentTime = 0; await v.play().catch(() => {}) }
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 160_000 }), bits: Blob[] = []
    rec.ondataavailable = e => { if (e.data.size) bits.push(e.data) }
    const done = new Promise<void>((ok, no) => { rec.onstop = () => ok(); rec.onerror = () => no(new Error('The recording stopped. Try again.')) })
    paint(g, text, back, dim, 0); rec.start(1000); source?.start()
    vol.gain.setValueAtTime(1, sound.currentTime + Math.max(0, seconds - 1.2)); vol.gain.linearRampToValueAtTime(0, sound.currentTime + seconds)
    const from = performance.now()
    await new Promise<void>((ok, no) => { timer = window.setInterval(() => { const t = (performance.now() - from) / 1000; if (stop.aborted) return no(new DOMException('Stopped', 'AbortError')); if (t >= seconds) return ok(); paint(g, text, back, dim, t); tell(t / seconds) }, 1000 / 30) }).finally(() => { if (rec.state !== 'inactive') rec.stop() })
    await done
    return { blob: new Blob(bits, { type }), ext: type.startsWith('video/mp4') ? 'mp4' : 'webm' }
  } finally { clearInterval(timer); copy?.pause(); stream.getTracks().forEach(t => t.stop()); void sound.close() }
}
