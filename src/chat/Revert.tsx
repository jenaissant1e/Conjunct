// Going back to before a message: it and everything after it leave the chat, the AI forgets them, and files can go back too.
import { useState } from 'react'
import { Undo2 } from 'lucide-react'
import { api } from '../lib/api'
import { twinOf, useStore } from '../lib/store'
import type { GitFile, Message, Session } from '../lib/types'
import { Button, confirm, Switch } from '../ui'
import { focusComposer, loadCheckpoints, setDraft, useLocal } from './local'
import { pointAt } from './logic/revert'
import { textOf } from './logic/parts'

const BACK: Record<GitFile['status'], string> = { added: 'will be removed', untracked: 'will be removed', deleted: 'comes back', modified: 'changes back', renamed: 'gets its old name', conflicted: 'changes back' }
const showing = (t: Session) => { if (useStore.getState().session?.id === t.id) useStore.setState({ session: t }) }

const showingDuo = (t: Session) => { if (useStore.getState().duo?.id === t.id) useStore.setState({ duo: t }) }

function Files({ files, onChange }: { files: GitFile[]; onChange: (on: boolean) => void }) {
  const [on, set] = useState(true)
  return <>
    <p>This message and everything after it leave the chat, and the AI forgets them. You can put it all back until you send something new.</p>
    <label className="ch-check"><Switch checked={on} onChange={v => { set(v); onChange(v) }} label="Also put files back" />Also put {files.length} {files.length === 1 ? 'file' : 'files'} back to how they were, including your own edits since then</label>
    {on && <ul className="ch-files">{files.map(f => <li key={f.path}><code>{f.rel}</code><span className="ch-dim">{BACK[f.status]}</span></li>)}</ul>}
  </>
}

export async function revertTo(m: Message) {
  const st = useStore.getState(), s = st.session, d = st.duo; if (!s || st.busy[s.id] || (d && st.busy[d.id])) return
  await st.guard(async () => {
    const cp = s.space === 'code' ? pointAt(s.messages, await api.checkpointList(s.id), m.id) : undefined
    const files = cp ? await api.checkpointChanges(cp.id) : []
    let back = files.length > 0
    if (files.length && !(await confirm({ title: 'Go back to before this message?', action: 'Revert', danger: true, body: <Files files={files} onChange={v => { back = v }} /> }))) return
    // Files first: if they can't go back, the chat stays as it is.
    const safety = back && cp ? await api.checkpointRestore(cp.id) : null
    showing(await api.sessionRevert(s.id, m.id, safety?.id))
    // The second AI forgets the same messages.
    const twin = d && twinOf(s, d, m); if (d && twin) showingDuo(await api.sessionRevert(d.id, twin.id))
    if (!useLocal.getState().drafts[s.id]?.text) setDraft(s.id, { text: textOf(m), attachments: m.attachments ?? [] })
    if (cp) void loadCheckpoints(s.id)
    focusComposer()
  })
}

/** Stays at the end of the chat until something new is sent. */
export function Reverted({ session }: { session: Session }) {
  const r = session.reverted, [busy, setBusy] = useState(false); if (!r?.messages.length) return null
  const n = r.messages.filter(m => m.role === 'user').length
  const redo = async () => {
    setBusy(true); const st = useStore.getState()
    await st.guard(async () => {
      if (r.files) await api.checkpointRestore(r.files)
      showing(await api.sessionUnrevert(session.id))
      if (st.duo?.reverted?.messages.length) showingDuo(await api.sessionUnrevert(st.duo.id))
      const d = useLocal.getState().drafts[session.id]?.text
      if (d && r.messages.some(m => m.role === 'user' && textOf(m) === d)) setDraft(session.id, { text: '', attachments: [] })
      if (r.files) void loadCheckpoints(session.id)
    })
    setBusy(false)
  }
  return <div className="ch-changes ch-reverted" role="status"><header><Undo2 size={15} aria-hidden /><b>{n === 1 ? 'Message' : `${n} messages`} reverted{r.files ? ', files put back' : ''}</b><span className="ch-dim">The AI no longer remembers {n === 1 ? 'it' : 'them'}</span><span className="ch-grow" /><Button size="s" loading={busy} onClick={redo}>Undo revert</Button></header></div>
}
