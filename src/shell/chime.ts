let ctx: AudioContext | null = null
/** Two soft notes. Made in code, so there is no sound file to load. */
export function chime() {
  try {
    ctx ??= new AudioContext(); const c = ctx, t = c.currentTime; void c.resume()
    for (const [f, at] of [[587, 0], [880, .11]]) {
      const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = f
      g.gain.setValueAtTime(0, t + at); g.gain.linearRampToValueAtTime(.07, t + at + .015); g.gain.exponentialRampToValueAtTime(.0001, t + at + .5)
      o.connect(g).connect(c.destination); o.start(t + at); o.stop(t + at + .55)
    }
  } catch { /* no sound device */ }
}
