import { ArrowRight, BookOpen, BookText, Globe, History, MousePointerClick, Server, Shapes, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { useStore, type View } from '../../lib/store'
import type { Capabilities as Caps, Settings } from '../../lib/types'
import { confirm, Select, Switch } from '../../ui'
import { capsOf, change } from './common'
type Row = { key: keyof Caps | 'memory'; name: string; note: string; icon: LucideIcon; to?: [View, string] }
const ROWS: Row[] = [
  { key: 'memory', name: 'Memory', note: 'AIs read the notes in your vault that fit your question and can save new ones.', icon: BookOpen, to: ['vault', 'Vault'] },
  { key: 'webSearch', name: 'Web search', note: 'AIs may search the web and open pages to answer you.', icon: Globe },
  { key: 'artifacts', name: 'Artifacts', note: 'Finished pages, diagrams and documents are collected in one place.', icon: Shapes, to: ['artifacts', 'Artifacts'] },
  { key: 'skills', name: 'Skills', note: 'AIs can follow the skills you have turned on.', icon: BookText, to: ['extensions', 'Extensions'] },
  { key: 'mcp', name: 'MCP servers', note: 'AIs can use the outside tools you have connected.', icon: Server, to: ['extensions', 'Extensions'] },
  { key: 'checkpoints', name: 'Checkpoints', note: 'Your project is saved before each turn in Code, so you can review and undo what an AI changed.', icon: History },
  { key: 'browserControl', name: 'Browser control', note: 'In Code, AIs can open pages, click and type in a browser. Each chat asks you first. Passwords, codes and card details are always left to you.', icon: MousePointerClick, to: ['browser', 'Eye'] },
]
import { leaveSettings } from '../state'
const BROWSERS = { eye: 'Eye, built in', chrome: 'Chrome', brave: 'Brave', edge: 'Edge' }
/** Which browser AIs use. The user's own one opens with a separate profile. */
function Which({ s }: { s: Settings }) {
  const [here, setHere] = useState<Settings['controlBrowser'][]>([])
  useEffect(() => { void api.controlBrowsers().then(setHere, () => {}) }, [])
  const now = s.controlBrowser ?? 'eye'
  return <div className="sh-cap-pick"><Select label="Browser for AIs" value={now} options={(['eye', ...new Set([...here, ...(now === 'eye' ? [] : [now])])] as Settings['controlBrowser'][]).map(b => ({ value: b, label: BROWSERS[b] }))} onChange={b => void change({ controlBrowser: b })} />{now !== 'eye' && <small>It opens in a window of its own, with a separate profile. It does not have your usual sign-ins there.</small>}</div>
}
export function Capabilities({ s }: { s: Settings }) {
  const caps = capsOf(s), [saving, setSaving] = useState<string | null>(null)
  const flip = async (r: Row, on: boolean) => {
    if (r.key === 'browserControl' && on && !(await confirm({ title: 'Let AIs control a browser?', action: 'Turn on', body: 'AIs can then act on web pages: open links, click, type and send forms, including on sites where you are signed in. Each chat still has to ask you first, and you can turn this off at any time.' }))) return
    setSaving(r.key); await change(r.key === 'memory' ? { memoryEnabled: on } : { capabilities: { ...capsOf(useStore.getState().settings), [r.key]: on } }); setSaving(null)
  }
  return (
    <ul className="sh-caps">{ROWS.map(r => (
      <li key={r.key} data-set={r.name}>
        <span className="sh-cap-icon" aria-hidden><r.icon size={17} /></span>
        <div><h3>{r.name}</h3><p>{r.note}</p>{r.key === 'browserControl' && caps.browserControl && <Which s={s} />}{r.to && <button type="button" className="sh-cap-link" onClick={() => leaveSettings(r.to![0])}>Open {r.to[1]}<ArrowRight size={12} /></button>}</div>
        <Switch label={r.name} checked={r.key === 'memory' ? s.memoryEnabled : caps[r.key]} disabled={saving === r.key} onChange={on => void flip(r, on)} />
      </li>
    ))}</ul>
  )
}
