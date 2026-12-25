// Turns a piece of the page into a picture, on this PC: the element and the app's own styles go into an SVG, which is drawn on a canvas.
export const TALLEST = 15_000

const asData = async (url: string) => { const b = await (await fetch(url)).blob(); return new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(b) }) }
let styles: Promise<string> | null = null
async function collect(): Promise<string> {
  const out: string[] = []
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList; try { rules = sheet.cssRules } catch { continue }
    for (const r of rules) {
      if (r instanceof CSSFontFaceRule) {
        // Only the fonts in use, and only their Latin part: each one is copied into the picture.
        const range = r.style.getPropertyValue('unicode-range'), src = /url\("?([^")]+)"?\)/.exec(r.style.getPropertyValue('src'))?.[1]
        if (!src || !/Geist/.test(r.style.getPropertyValue('font-family')) || (range && !/U\+0*0?-?0*FF/i.test(range.split(',')[0]))) continue
        const data = await asData(new URL(src, sheet.href ?? location.href).href).catch(() => ''); if (data) out.push(r.cssText.replace(/url\([^)]*\)/, `url(${data})`))
      } else if (!(r instanceof CSSKeyframesRule)) out.push(r.cssText)
    }
  }
  return out.join('\n')
}
/** Colours, sizes and fonts are variables on the page's root, which a picture does not have. */
function variables(css: string): string {
  const root = getComputedStyle(document.documentElement), names = new Set(css.match(/--[a-z][\w-]*(?=\s*:)/gi) ?? [])
  return [...names].map(n => [n, root.getPropertyValue(n).trim()]).filter(x => x[1]).map(([n, v]) => `${n}:${v}`).join(';')
}
export async function shoot(el: HTMLElement): Promise<Blob> {
  const w = el.offsetWidth, h = el.offsetHeight
  if (h > TALLEST) throw new Error('This is too long for one picture. Choose fewer messages.')
  styles ??= collect().catch(e => { styles = null; throw e })
  const css = await styles, copy = el.cloneNode(true) as HTMLElement
  const real = [...el.querySelectorAll('img')]
  await Promise.all([...copy.querySelectorAll('img')].map(async (i, k) => { const src = real[k]?.currentSrc || real[k]?.src; const data = src ? await (src.startsWith('data:') ? src : asData(src).catch(() => '')) : ''; if (data) i.src = data; else i.remove(); i.removeAttribute('srcset'); i.removeAttribute('loading') }))
  copy.querySelectorAll('button, script, iframe, video').forEach(x => { if (x.matches('.is-kept')) return; if (x.tagName !== 'BUTTON' || !x.textContent?.trim()) x.remove() })
  const box = document.createElement('div'); box.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
  for (const a of document.documentElement.attributes) if (a.name.startsWith('data-')) box.setAttribute(a.name, a.value)
  box.setAttribute('style', `${variables(css)};width:${w}px;font-family:var(--font-ui);font-size:var(--fs);color:var(--text-1);line-height:1.5`)
  const style = document.createElement('style'); style.textContent = `${css}\n*,*::before,*::after{animation:none!important;transition:none!important;content-visibility:visible!important}`
  box.append(style, copy)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(box)}</foreignObject></svg>`
  const img = new Image(); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await img.decode().catch(() => { throw new Error('The picture could not be made. Try fewer messages.') })
  const k = h * 2 > 16_000 ? 1 : 2, c = document.createElement('canvas'); c.width = w * k; c.height = h * k
  const g = c.getContext('2d')!; g.scale(k, k)
  // The fonts inside the picture are ready a moment after the picture itself.
  g.drawImage(img, 0, 0); await new Promise(r => setTimeout(r, 120)); g.clearRect(0, 0, w, h); g.drawImage(img, 0, 0)
  return new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('The picture could not be made.'))), 'image/png'))
}
