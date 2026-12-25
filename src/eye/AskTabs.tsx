import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import { Button, Dialog } from '../ui'
import { hostOf, pageDraft } from '../tools/ext'
import { COMPARE, isWeb, shares, SUMMARY_ALL } from './logic'
import { TabIcon } from './parts'
import { current, useEye } from './store'

const MAX = 6
/** Puts the text of several open pages in one message. Private tabs are left out; nothing is sent by itself. */
export function AskTabs({ open, onClose, onDraft }: { open: boolean; onClose: () => void; onDraft: () => void }) {
  const tabs = useEye(s => s.tabs).filter(t => isWeb(t.url) && !t.private), [on, setOn] = useState<number[]>([]), [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { const cur = current(), ready = tabs.filter(t => t.id && !t.error); setOn([...ready.filter(t => t.key === cur.key), ...ready.filter(t => t.key !== cur.key)].slice(0, MAX).map(t => t.key)) } }, [open])
  const picked = tabs.filter(t => t.id && on.includes(t.key)), flip = (k: number) => setOn(l => (l.includes(k) ? l.filter(x => x !== k) : [...l, k]))
  const use = async (say: string) => {
    const s = useStore.getState(); setBusy(true)
    const got = await Promise.allSettled(picked.map(t => api.browserText(t.id!))); setBusy(false)
    const pages = got.flatMap(r => (r.status === 'fulfilled' ? [r.value] : [])), lost = got.length - pages.length
    if (!pages.length) return s.toast('None of these pages could be read yet. Try again when they have loaded.', 'error')
    if (lost) s.toast(lost === 1 ? 'One page could not be read and was left out.' : `${lost} pages could not be read and were left out.`, 'info')
    const room = shares(pages.map(p => p.text.length)); s.draft(say + pages.map((p, i) => pageDraft(p, room[i])).join('')); onClose(); onDraft()
  }
  return (
    <Dialog open={open} onClose={onClose} title="Ask about several tabs" width={520} footer={<><Button variant="ghost" disabled={!picked.length || busy} onClick={() => void use('')}>Write my own question</Button><Button disabled={picked.length < 2 || busy} onClick={() => void use(SUMMARY_ALL)}>Summarise</Button><Button variant="primary" loading={busy} disabled={picked.length < 2} onClick={() => void use(COMPARE)}>Compare</Button></>}>
      {tabs.length ? <ul className="ey-pick">{tabs.map(t => { const sel = !!t.id && on.includes(t.key); return <li key={t.key}><label><input type="checkbox" checked={sel} disabled={!t.id || (!sel && picked.length >= MAX)} onChange={() => flip(t.key)} /><TabIcon t={t} /><span>{t.title || hostOf(t.url)}</span><small>{t.id ? hostOf(t.url) : 'Open it once first'}</small></label></li> })}</ul> : <p className="ey-dim">Open some pages first, then come back here.</p>}
      <p className="ey-dim ey-pick-note">Up to {MAX} tabs. Their text goes into the message box, so you can check it before you send. Private tabs are never listed.</p>
    </Dialog>
  )
}
