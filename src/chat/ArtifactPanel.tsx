import './chat.css'
import { useEffect, useState } from 'react'
import { ArrowUp, Check, Copy, Download, History, MessageSquare, X } from 'lucide-react'
import { save } from '@tauri-apps/plugin-dialog'
import { isTauri } from '@tauri-apps/api/core'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { Artifact } from '../lib/types'
import { Button, IconButton, Menu, Segmented, Spinner } from '../ui'
import ArtifactPreview, { canPreview } from './ArtifactPreview'
import { copyText, loadArtifacts, putArtifact, useArtifacts } from './local'
import { ago } from './logic/parts'
import { CodeBlock } from './Markdown'
import { KIND } from './MessageView'

const LANG_EXT: Record<string, string> = { typescript: 'ts', javascript: 'js', python: 'py', rust: 'rs', csharp: 'cs', markdown: 'md', shell: 'sh', bash: 'sh', powershell: 'ps1', ruby: 'rb', kotlin: 'kt', yaml: 'yml', text: 'txt', 'c++': 'cpp' }
const ext = (a: Artifact) => ({ html: 'html', svg: 'svg', mermaid: 'mmd', markdown: 'md', code: LANG_EXT[a.language ?? ''] ?? (/^[a-z0-9]{1,5}$/.test(a.language ?? '') ? a.language! : 'txt') })[a.kind]
export const langOf = (a: Artifact) => ({ html: 'html', svg: 'xml', mermaid: 'mermaid', markdown: 'markdown', code: a.language ?? '' })[a.kind]
export const fileName = (a: Artifact) => `${a.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').slice(0, 80) || 'Artifact'}.${ext(a)}`
export async function saveArtifact(a: Artifact) {
  const st = useStore.getState()
  await st.guard(async () => {
    const e = ext(a), path = isTauri() ? await save({ title: 'Save as file', defaultPath: fileName(a), filters: [{ name: KIND[a.kind].label, extensions: [e] }] }) : fileName(a)
    if (!path) return
    await api.artifactSave(a.id, path); st.toast(`Saved ${path.split(/[\\/]/).pop()}`, 'ok')
  })
}

/** In a tab of the side panel (`id`, `onClose`), or on the Artifacts screen, where it follows the one chosen there. */
export default function ArtifactPanel(tab: { id?: string; onClose?: () => void }) {
  const chosen = useStore(s => s.activeArtifact), id = tab.id ?? chosen, inTab = !!tab.id, latest = useArtifacts(s => s.list.find(a => a.id === id)), session = useStore(s => s.session), view = useStore(s => s.view)
  const [versions, setVersions] = useState<Artifact[]>([]), [ver, setVer] = useState<number | null>(null), [look, setLook] = useState<'preview' | 'code'>('preview'), [ask, setAsk] = useState(''), [missing, setMissing] = useState(''), st = useStore.getState()
  const close = () => (tab.onClose ? tab.onClose() : useStore.setState({ activeArtifact: null }))
  useEffect(() => { setVer(null); setAsk(''); setLook('preview'); setMissing(''); setVersions([]) }, [id])
  useEffect(() => {
    if (!id) return
    let on = true
    if (!latest) loadArtifacts(undefined, true).then(() => { if (on && !useArtifacts.getState().list.some(a => a.id === id)) setMissing('This artifact was deleted.') }, e => on && setMissing(String(e instanceof Error ? e.message : e)))
    else api.artifactVersions(id).then(v => on && setVersions([...v].sort((a, b) => b.version - a.version)), () => on && setVersions([]))
    return () => { on = false }
  }, [id, latest?.version, !latest])
  if (!id) return null
  if (!latest) return <div className="ch-panel">{!inTab && <header className="ch-panel-head"><span className="ch-grow" /><IconButton label="Close" onClick={close}><X size={16} /></IconButton></header>}<div className="ch-center">{missing ? <p className="ch-dim">{missing}</p> : <Spinner label="Loading" />}</div></div>
  const a = versions.find(v => v.version === ver) ?? latest, old = a.version !== latest.version, shows = canPreview(a), K = KIND[a.kind]
  const restore = () => st.guard(async () => { putArtifact(await api.artifactUpdate(latest.id, { content: a.content })); setVer(null); st.toast('This version is the current one again.', 'ok') })
  const change = async () => {
    const t = ask.trim(); if (!t) return
    if (st.session?.id !== latest.sessionId) { await st.openSession(latest.sessionId); if (useStore.getState().session?.id !== latest.sessionId) return; useStore.setState({ activeArtifact: latest.id }) }
    else if (view !== 'session') st.setView('session')
    useStore.getState().draft(`Change "${latest.title}": ${t}\n\nReply with the complete new version.`); setAsk('')
  }
  return (
    <section className="ch-panel" aria-label={`Artifact: ${a.title}`}>
      <header className="ch-panel-head">
        <K.Icon size={16} aria-hidden /><h2 title={a.title}>{a.title}</h2>
        {versions.length > 1 && <Menu align="end" label="Versions" trigger={<button type="button" className="ch-tool-btn"><History size={13} aria-hidden />Version {a.version}</button>} items={versions.map(v => ({ label: `Version ${v.version}, ${ago(v.updatedAt)}`, icon: v.version === a.version ? <Check size={14} /> : undefined, onSelect: () => setVer(v.version) }))} />}
        <IconButton label="Copy" onClick={() => copyText(a.content)}><Copy size={15} /></IconButton>
        {!old && <IconButton label="Save as file" onClick={() => saveArtifact(a)}><Download size={15} /></IconButton>}
        {!inTab && <IconButton label="Close" onClick={close}><X size={16} /></IconButton>}
      </header>
      <div className="ch-panel-sub">
        {shows ? <Segmented label="View" value={look} onChange={setLook} options={[{ value: 'preview', label: 'Preview' }, { value: 'code', label: 'Code' }]} /> : <span className="ch-dim">{K.label}</span>}
        <span className="ch-grow" />
        {(session?.id !== latest.sessionId || view !== 'session') && <Button size="s" variant="ghost" icon={<MessageSquare size={13} />} onClick={async () => { await st.openSession(latest.sessionId); if (useStore.getState().session?.id === latest.sessionId) useStore.setState({ activeArtifact: latest.id }) }}>Open chat</Button>}
      </div>
      {old && <p className="ch-preview-note">You are looking at version {a.version}. <button type="button" className="ch-link" onClick={restore}>Make it the current one</button></p>}
      <div className="ch-panel-body">{shows && look === 'preview' ? <ArtifactPreview a={a} /> : <CodeBlock code={a.content} lang={langOf(a)} />}</div>
      <form className="ch-panel-ask" onSubmit={e => { e.preventDefault(); void change() }}>
        <input value={ask} onChange={e => setAsk(e.target.value)} placeholder="Ask for a change" aria-label="Ask for a change" />
        <IconButton type="submit" size="s" tip="top" label="Put it in the message box" disabled={!ask.trim()}><ArrowUp size={15} /></IconButton>
      </form>
    </section>
  )
}
