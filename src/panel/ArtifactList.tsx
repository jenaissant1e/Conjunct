import '../chat/chat.css'
import { useEffect, useState } from 'react'
import { Shapes } from 'lucide-react'
import { useStore } from '../lib/store'
import { Button, Empty, Spinner } from '../ui'
import { holdArtifacts, loadArtifacts, useArtifacts } from '../chat/local'
import { ago } from '../chat/logic/parts'
import { KIND } from '../chat/MessageView'
import * as T from '../code/tabs'
/** Everything the AIs made, this conversation first. */
export default function ArtifactList() {
  const list = useArtifacts(s => s.list), all = useArtifacts(s => s.loaded['*']), here = useStore(s => s.session?.id), [error, setError] = useState('')
  const load = () => { setError(''); loadArtifacts().catch(e => setError(String(e instanceof Error ? e.message : e))) }
  useEffect(() => { const letGo = holdArtifacts(); load(); return letGo }, [])
  if (error) return <Empty icon={<Shapes size={20} />} title="Artifacts could not be loaded" body={error} action={<Button onClick={load}>Try again</Button>} />
  if (!all && !list.length) return <div className="pn-wait"><Spinner label="Loading" /></div>
  if (!list.length) return <Empty icon={<Shapes size={20} />} title="Nothing here yet" body="Ask an AI for a web page, a drawing, a diagram or a document. It opens here." />
  const groups = [['This conversation', list.filter(a => a.sessionId === here)], [list.some(a => a.sessionId === here) ? 'Other conversations' : 'All artifacts', list.filter(a => a.sessionId !== here)]] as const
  return <div className="pn-running">{groups.map(([name, l]) => l.length > 0 && <section key={name} aria-label={name}><h3>{name}</h3><ul>{l.map(a => { const K = KIND[a.kind]; return (
    <li key={a.id} className="pn-done"><button type="button" onClick={() => useStore.getState().openFile(T.artifactTab(a.id))}><K.Icon size={16} aria-hidden /><span className="pn-jobtext"><b>{a.title}</b><small><i>{K.label}</i>{a.version > 1 && <i>Version {a.version}</i>}<i>{ago(a.updatedAt)}</i></small></span></button></li>) })}</ul></section>)}</div>
}
