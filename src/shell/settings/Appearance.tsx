import { useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUp, Check, ImagePlus, RotateCcw } from 'lucide-react'
import { BRAND } from '../../lib/brand'
import { useStore } from '../../lib/store'
import type { Settings as S } from '../../lib/types'
import { Button, confirm, cx, Logo, Segmented, Select, Switch } from '../../ui'
import { accentFor, appearanceOf, DEFAULT_APPEARANCE, dimFor, onLook, shrinkPicture, themeOf } from '../theme'
import { setLook, setWork, useLook, useWork, type Work } from '../../chat/work'
import { change, changeSoon, Field, setAppearance } from './common'

export const THEMES: { id: S['theme']; name: string; note: string }[] = [{ id: 'midnight', name: 'Midnight', note: 'Near black' }, { id: 'graphite', name: 'Graphite', note: 'Softer grey' }, { id: 'daylight', name: 'Daylight', note: 'Light' }]
const PRESETS: [string, string][] = [['#5b8dff', 'Blue'], ['#2fb8a6', 'Teal'], ['#4fbf67', 'Green'], ['#e0b040', 'Yellow'], ['#ef8a4c', 'Orange'], ['#ef5d6f', 'Red'], ['#e07ab0', 'Pink'], ['#c2c6cc', 'Silver']]

function Festive() {
  return <Field title="Seasonal theme" note="Christmas has the festive logo, lights and snow, New Year has golden lights and fireworks. Automatic switches with the calendar."><Segmented label="Seasonal theme" value={useLook(s => s.season)} onChange={season => setLook({ season })} options={[{ value: 'auto', label: 'Automatic' }, { value: 'off', label: 'Off' }, { value: 'christmas', label: 'Christmas' }, { value: 'newyear', label: 'New Year' }]} /></Field>
}
function Suggest() {
  return <Field title="Suggest the best AI" note="Says when another AI you have ranks clearly better for what you are typing. Your words are only read on this PC."><Switch label="Suggest the best AI" checked={useLook(s => s.suggest)} onChange={suggest => setLook({ suggest })} /></Field>
}
function Bottom() {
  const on = useLook(s => s.statusBar)
  return <Field title="Bar at the bottom" note="Folder, branch, permission mode, Preview and Terminal below a code session."><Switch label="Bar at the bottom" checked={on} onChange={statusBar => setLook({ statusBar })} /></Field>
}
function ShowWork() {
  const show = useWork(s => s.show), own = useLook(s => s.own)
  return <><Field title="Reply style" note="Replies look like each AI's own app: Claude, ChatGPT, Antigravity or OpenCode. Or all of them the Conjunct way."><Segmented label="Reply style" value={own ? 'own' : 'same'} onChange={v => setLook({ own: v === 'own' })} options={[{ value: 'own', label: 'Like its app' }, { value: 'same', label: 'Conjunct' }]} /></Field>
    {!own && <Field title="AI activity" note="Full shows what an AI thinks, every command with its output and every change, as it happens. Short folds them into one line."><Segmented<Work> label="AI activity" value={show} onChange={setWork} options={[{ value: 'full', label: 'Full' }, { value: 'short', label: 'Short' }]} /></Field>}</>
}

function Preview() {
  return (
    <div className="sh-prev" aria-hidden>
      <div className="sh-prev-user">Which day should I sow the peppers?</div>
      <div className="sh-prev-ai">Count back nine weeks from the last frost. The app does it with <a>plantingWindow</a>:</div>
      <pre><span className="k">const</span> start = <span className="f">plantingWindow</span>(frost, <span className="n">9</span>){'\n'}<span className="c">// 16 February</span></pre>
      <div className="sh-prev-box"><span>Ask anything</span><i><ArrowUp size={16} /></i></div>
    </div>
  )
}
function Slider({ label, min, max, value, unit, onChange }: { label: string; min: number; max: number; value: number; unit: string; onChange: (n: number) => void }) {
  return <span className="sh-size"><input type="range" className="sh-range" min={min} max={max} step={1} value={value} aria-label={label} aria-valuetext={`${value} ${unit}`} onChange={e => onChange(Number(e.target.value))} /><output>{value} {unit}</output></span>
}

export function Appearance({ s }: { s: S }) {
  const a = appearanceOf(s), theme = themeOf(s.theme, a.followSystem), brand = useStore(x => x.models.find(m => m.key === x.modelKey)?.brand), pick = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false)
  const dim = useSyncExternalStore(onLook, () => dimFor(a.backgroundDim)), custom = a.accent !== 'company' && !PRESETS.some(([c]) => c === a.accent), shown = custom ? accentFor(a.accent, theme).accent : ''
  const chooseTheme = (id: S['theme']) => void change({ theme: id, appearance: { ...a, followSystem: a.followSystem && id !== 'daylight' } })
  const addPicture = async (f?: File) => { if (!f) return; setBusy(true); const g = useStore.getState().guard; const url = await g(() => shrinkPicture(f)); if (url) await setAppearance({ background: url }); setBusy(false) }
  const reset = async () => { if (await confirm({ title: 'Reset the appearance?', body: 'Theme, colours, fonts, sizes and the background picture go back to how the app came. Nothing else changes.', action: 'Reset appearance' })) await change({ theme: 'midnight', fontSize: 14, motion: 'full', appearance: DEFAULT_APPEARANCE }) }
  return (
    <>
      <div className="sh-themes" role="radiogroup" aria-label="Theme" data-set="Theme">
        {THEMES.map(t => (
          <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} className="sh-theme" onClick={() => chooseTheme(t.id)}>
            <span className="sh-theme-pic" data-theme={t.id} aria-hidden><i className="a"><b /><b /><b /></i><i className="b"><b className="u" /><b /><b /><b className="s" /><em /></i></span>
            <span className="sh-theme-name">{t.name}<small>{t.note}</small>{theme === t.id && <Check size={15} />}</span>
          </button>
        ))}
      </div>
      <Field title="Follow Windows" note={`Daylight when Windows uses light mode, ${s.theme === 'graphite' ? 'Graphite' : 'Midnight'} when it uses dark.`}><Switch label="Follow Windows" checked={a.followSystem} onChange={followSystem => void setAppearance({ followSystem })} /></Field>
      <Preview />
      <Field title="Accent colour" stack note={a.accent === 'company' ? `Follows the AI you choose. Now: ${brand ? BRAND[brand].label : 'waiting for the AIs'}.` : custom && shown.toLowerCase() !== a.accent.toLowerCase() ? 'Your colour is shifted a little so it stays readable in this theme.' : 'Used for the send button, focus and what is selected.'}>
        <div className="sh-accents" role="radiogroup" aria-label="Accent colour">
          <button type="button" role="radio" aria-checked={a.accent === 'company'} className="sh-accent-co" onClick={() => void setAppearance({ accent: 'company' })}>{brand && <Logo brand={brand} size={14} />}Follow the AI</button>
          {PRESETS.map(([c, n]) => <button key={c} type="button" role="radio" aria-checked={a.accent === c} aria-label={n} title={n} className="sh-dot" style={{ '--c': accentFor(c, theme).accent, '--i': accentFor(c, theme).ink } as React.CSSProperties} onClick={() => void setAppearance({ accent: c })}>{a.accent === c && <Check size={14} />}</button>)}
          <label className={cx('sh-dot is-custom', custom && 'is-on')} title="Your own colour" style={custom ? { '--c': shown } as React.CSSProperties : undefined}><input type="color" aria-label="Your own colour" value={custom ? a.accent : '#5b8dff'} onChange={e => setAppearance({ accent: e.target.value }, true)} /></label>
        </div>
      </Field>
      <Field title="Density" note="Compact fits more on the screen."><Segmented label="Density" value={a.density} onChange={density => void setAppearance({ density })} options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} /></Field>
      <Field title="Text size"><Slider label="Text size" min={13} max={18} value={s.fontSize} unit="px" onChange={fontSize => changeSoon({ fontSize })} /></Field>
      <Field title="App font"><Segmented label="App font" value={a.uiFont} onChange={uiFont => void setAppearance({ uiFont })} options={[{ value: 'geist', label: 'Geist' }, { value: 'system', label: 'Windows' }]} /></Field>
      <Field title="Code font"><Select label="Code font" value={a.codeFont} onChange={codeFont => void setAppearance({ codeFont })} options={[{ value: 'geist-mono', label: 'Geist Mono' }, { value: 'cascadia', label: 'Cascadia Code' }, { value: 'consolas', label: 'Consolas' }]} /></Field>
      <Field title="Code size"><Slider label="Code size" min={11} max={20} value={a.codeFontSize} unit="px" onChange={codeFontSize => setAppearance({ codeFontSize }, true)} /></Field>
      <Festive />
      <ShowWork />
      <Suggest />
      <Bottom />
      <Field title="Chat width"><Segmented label="Chat width" value={a.chatWidth} onChange={chatWidth => void setAppearance({ chatWidth })} options={[{ value: 'narrow', label: 'Narrow' }, { value: 'normal', label: 'Normal' }, { value: 'wide', label: 'Wide' }]} /></Field>
      <Field title="Corners"><Segmented label="Corners" value={a.corners} onChange={corners => void setAppearance({ corners })} options={[{ value: 'sharp', label: 'Sharp' }, { value: 'soft', label: 'Soft' }, { value: 'round', label: 'Round' }]} /></Field>
      <Field title="Depth" note="Shadows, raised edges and the light behind the message box."><Switch label="Depth" checked={a.depth} onChange={depth => void setAppearance({ depth })} /></Field>
      <Field title="Motion" note="Reduced removes slides and fades. If Windows asks for less motion, the app always follows it."><Segmented label="Motion" value={s.motion} onChange={motion => void change({ motion })} options={[{ value: 'full', label: 'Full' }, { value: 'reduced', label: 'Reduced' }]} /></Field>
      <Field title="Background picture" note={a.background ? undefined : 'Shown dimmed behind the app. Stays on this PC.'} stack={!!a.background}>
        {a.background ? (
          <div className="sh-bgset">
            <img src={a.background} alt="" />
            <div><span className="sh-bgset-row">Dim<Slider label="Dim the picture" min={0} max={95} value={a.backgroundDim} unit="%" onChange={backgroundDim => setAppearance({ backgroundDim }, true)} /></span>
              {dim > a.backgroundDim && <p className="sh-muted">Held at {dim}% so text stays readable over this picture.</p>}
              <div className="sh-row-btns"><Button size="s" loading={busy} onClick={() => pick.current?.click()}>Change picture</Button><Button size="s" variant="ghost" onClick={() => void setAppearance({ background: null })}>Remove</Button></div></div>
          </div>
        ) : <Button icon={<ImagePlus size={15} />} loading={busy} onClick={() => pick.current?.click()}>Choose a picture</Button>}
        <input ref={pick} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif" hidden onChange={e => { void addPicture(e.target.files?.[0]); e.target.value = '' }} />
      </Field>
      <div className="sh-set"><span /><Button variant="ghost" icon={<RotateCcw size={15} />} onClick={() => void reset()}>Reset appearance</Button></div>
    </>
  )
}
