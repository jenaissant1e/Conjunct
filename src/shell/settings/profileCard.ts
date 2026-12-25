import type { Profile, UsageStats } from '../../lib/types'
import { duration, peakDay } from '../../tools/profile'
import { calendar, plural, short } from '../../tools/usage'
import { GITHUB } from './githubMark'

export const W = 1200, BG = '#17181b'
const PAD = 72, INK = '#f2f3f5', SOFT = 'rgb(242 243 245 / .6)'
const picture = async (url: string) => { const i = new Image(); i.src = url; await i.decode(); return i }

export interface CardParts { picture: boolean; handle: boolean; github: boolean; totals: boolean; activity: boolean }
/** Everything that is written on the card, on a clear background. Only totals: no chats, projects or file names. */
export async function drawCard(p: Profile, u: UsageStats, show: CardParts, shade: boolean): Promise<HTMLCanvasElement> {
  const font = getComputedStyle(document.documentElement).getPropertyValue('--font-ui') || 'sans-serif'
  await Promise.all([500, 600].map(w => document.fonts.load(`${w} 40px ${font}`).catch(() => [])))
  const c = document.createElement('canvas'); c.width = W; c.height = show.activity ? (show.totals ? 630 : 486) : show.totals ? 400 : 248
  const g = c.getContext('2d'); if (!g) throw new Error('The card could not be drawn.')
  const text = (t: string, x: number, y: number, size: number, weight = 500, fill = INK, max?: number) => { g.font = `${weight} ${size}px ${font}`; g.fillStyle = fill; g.fillText(t, x, y, max) }
  if (shade) { g.shadowColor = 'rgb(0 0 0 / .55)'; g.shadowBlur = 14 }
  // who
  const R = 52, cx = PAD + R, cy = PAD + R, name = p.name.trim() && p.name !== 'You' ? p.name.trim() : 'Conjunct user'
  g.save(); g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip()
  if (p.avatar && show.picture) g.drawImage(await picture(p.avatar), cx - R, cy - R, R * 2, R * 2)
  else { g.fillStyle = 'rgb(242 243 245 / .14)'; g.fillRect(cx - R, cy - R, R * 2, R * 2); g.textAlign = 'center'; g.textBaseline = 'middle'; text(name.split(/\s+/).slice(0, 2).map(x => [...x][0]).join('').toUpperCase(), cx, cy + 3, 42, 600) }
  g.restore(); g.textAlign = 'left'; g.textBaseline = 'alphabetic'
  const x = PAD + R * 2 + 28, handle = show.handle && p.handle ? `@${p.handle}` : '', hub = show.github ? p.github : null
  text(name, x, handle || hub ? cy : cy + 16, 46, 600, INK, 640)
  let at = x
  if (handle) { text(handle, at, cy + 40, 26, 500, SOFT, 300); at += Math.min(300, g.measureText(handle).width) + 26 }
  if (hub) { g.save(); g.translate(at, cy + 18); g.scale(1.6, 1.6); g.fillStyle = INK; g.fill(new Path2D(GITHUB)); g.restore(); text(`${hub.login}  ·  ${plural(hub.repos, 'repository', 'repositories')}`, at + 36, cy + 40, 26, 500, SOFT, 420) }
  // brand, top right: the same drawing as public/icon.svg
  g.font = `600 30px ${font}`; const bw = g.measureText('Conjunct').width; text('Conjunct', W - PAD - bw, cy + 10, 30, 600)
  g.drawImage(await picture('/icon.svg'), W - PAD - bw - 66, cy - 25, 50, 50)
  // numbers
  if (show.totals) {
  const peak = peakDay(u.days), facts = [['Lifetime tokens', short(u.total.total)], ['Peak day', peak ? short(peak.total) : '–'], ['Longest task', duration(u.longestMs)], ['Longest streak', plural(u.longestStreak, 'day')]], step = (W - PAD * 2) / facts.length
  facts.forEach(([k, v], i) => { text(v, PAD + i * step, 292, 44, 600, INK, step - 20); text(k, PAD + i * step, 328, 22, 500, SOFT) })
  }
  // the last year
  if (show.activity) {
  g.shadowBlur = 0
  const y0 = show.totals ? 400 : 256, { cols } = calendar(u.days, new Date()), pitch = (W - PAD * 2) / cols.length, size = pitch - 4
  cols.forEach((col, x) => col.forEach((d, y) => { if (d.future) return; g.fillStyle = `rgb(242 243 245 / ${[.08, .28, .48, .72, 1][d.level]})`; g.beginPath(); g.roundRect(PAD + x * pitch, y0 + y * pitch, size, size, 4); g.fill() }))
  }
  return c
}
