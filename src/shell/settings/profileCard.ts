import type { Profile, UsageStats } from '../../lib/types'
import { duration, peakDay } from '../../tools/profile'
import { calendar, plural, short } from '../../tools/usage'

const W = 1200, H = 630, PAD = 72, BG = '#1d3b34', INK = '#f3eee3', SOFT = 'rgb(243 238 227 / .66)'
const picture = async (url: string) => { const i = new Image(); i.src = url; await i.decode(); return i }

/** The shareable card, drawn at 1200 x 630. Only totals: no chats, projects or file names. */
export async function drawCard(p: Profile, u: UsageStats): Promise<Blob> {
  const font = getComputedStyle(document.documentElement).getPropertyValue('--font-ui') || 'sans-serif'
  await Promise.all([500, 600].map(w => document.fonts.load(`${w} 40px ${font}`).catch(() => [])))
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d'); if (!g) throw new Error('The card could not be drawn.')
  const text = (t: string, x: number, y: number, size: number, weight = 500, fill = INK, max?: number) => { g.font = `${weight} ${size}px ${font}`; g.fillStyle = fill; g.fillText(t, x, y, max) }
  g.fillStyle = BG; g.fillRect(0, 0, W, H)
  // who
  const R = 52, cx = PAD + R, cy = PAD + R, name = p.name.trim() && p.name !== 'You' ? p.name.trim() : 'Conjunct user'
  g.save(); g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip()
  if (p.avatar) g.drawImage(await picture(p.avatar), cx - R, cy - R, R * 2, R * 2)
  else { g.fillStyle = 'rgb(243 238 227 / .14)'; g.fillRect(cx - R, cy - R, R * 2, R * 2); g.textAlign = 'center'; g.textBaseline = 'middle'; text(name.split(/\s+/).slice(0, 2).map(x => [...x][0]).join('').toUpperCase(), cx, cy + 3, 42, 600) }
  g.restore(); g.textAlign = 'left'; g.textBaseline = 'alphabetic'
  text(name, PAD + R * 2 + 28, p.handle ? cy : cy + 16, 46, 600, INK, 640); if (p.handle) text(`@${p.handle}`, PAD + R * 2 + 28, cy + 40, 26, 500, SOFT, 640)
  // brand, top right: the same drawing as public/icon.svg
  const mark = new Path2D('M64 256a128 128 0 1 1 256 0a128 128 0 1 1-256 0ZM192 256a128 128 0 1 1 256 0a128 128 0 1 1-256 0Z'), almond = new Path2D('M256 178A102 102 0 0 1 256 334A102 102 0 0 1 256 178Z')
  g.font = `600 30px ${font}`; const bw = g.measureText('Conjunct').width; text('Conjunct', W - PAD - bw, cy + 10, 30, 600)
  g.save(); g.translate(W - PAD - bw - 34, cy); g.rotate(-Math.PI / 4); g.scale(.115, .115); g.translate(-256, -256); g.fillStyle = INK; g.fill(mark, 'evenodd'); g.fill(almond); g.restore()
  // numbers
  const peak = peakDay(u.days), facts = [['Lifetime tokens', short(u.total.total)], ['Peak day', peak ? short(peak.total) : '–'], ['Longest task', duration(u.longestMs)], ['Longest streak', plural(u.longestStreak, 'day')]], step = (W - PAD * 2) / facts.length
  facts.forEach(([k, v], i) => { text(v, PAD + i * step, 292, 44, 600, INK, step - 20); text(k, PAD + i * step, 328, 22, 500, SOFT) })
  // the last year
  const { cols } = calendar(u.days, new Date()), pitch = (W - PAD * 2) / cols.length, size = pitch - 4
  cols.forEach((col, x) => col.forEach((d, y) => { if (d.future) return; g.fillStyle = `rgb(243 238 227 / ${[.08, .28, .48, .72, 1][d.level]})`; g.beginPath(); g.roundRect(PAD + x * pitch, 400 + y * pitch, size, size, 4); g.fill() }))
  return new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('The card could not be drawn.'))), 'image/png'))
}
