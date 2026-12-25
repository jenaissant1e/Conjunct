import './phone.css'
import { useEffect, useState } from 'react'
import { RefreshCw, Smartphone } from 'lucide-react'
import { renderSVG } from 'uqr'
import { api } from '../lib/api'
import type { PhoneLink } from '../lib/types'
import { Button, confirm, Spinner, Switch } from '../ui'
import { Field } from '../shell/settings/common'
import { setPhone, usePhone } from './state'

export function PhoneSettings() {
  const { on, control } = usePhone(), [link, setLink] = useState<PhoneLink | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [show, setShow] = useState(false)
  const take = async (f: () => Promise<PhoneLink>) => { try { setLink(await f()); setErr(''); return true } catch (e) { setErr(String(e)); return false } }
  useEffect(() => { if (!on) return setLink(null); void take(api.phoneLink); const t = setInterval(() => void take(api.phoneLink), 4000); return () => clearInterval(t) }, [on])
  const flip = async (v: boolean) => { setBusy(true); if (await take(() => api.phoneSet(v)) || !v) { setPhone({ on: v }); setShow(v) } setBusy(false) }
  const renew = async () => { if (await confirm({ title: 'Make a new code?', body: 'Phones that are connected now lose access until they scan the new code.', action: 'New code' })) { setBusy(true); await take(() => api.phoneSet(true, true)); setShow(true); setBusy(false) } }
  return <>
    <Field title="Phone companion" note="Read replies, answer questions and write to your AIs from your phone, while this PC is on and both are in the same Wi-Fi."><Switch label="Phone companion" checked={on} disabled={busy} onChange={v => void flip(v)} /></Field>
    {on && <div className="ph-pair">{link?.url ? <>
      <button type="button" className={show ? 'ph-code' : 'ph-code is-hidden'} aria-label={show ? 'Hide the code' : 'Show the code'} onClick={() => setShow(!show)}><span aria-hidden dangerouslySetInnerHTML={{ __html: renderSVG(link.url, { border: 2 }) }} />{!show && <b>Show code</b>}</button>
      <div><h3><Smartphone size={16} />{link.connected ? 'A phone is connected' : 'Scan this with your phone’s camera'}</h3><ol><li>Connect the phone to the same Wi-Fi as this PC.</li><li>If Windows asks about the firewall, allow private networks.</li><li>Scan the code and open the page. Add it to your home screen to keep it.</li></ol><p>Treat the code like a key: whoever scans it can use your chats. Everything between phone and PC is encrypted and never leaves your network.</p><Button size="s" icon={<RefreshCw size={13} />} loading={busy} onClick={() => void renew()}>New code</Button></div></> : err ? <p className="pf-err" role="alert">{err}</p> : <Spinner size={18} label="Starting" />}</div>}
    {on && <Field title="Full control from the phone" note="Also lets the phone approve actions and write to chats that change files without asking. Without it, the phone can read everything, but only write where the AI asks first."><Switch label="Full control from the phone" checked={control} onChange={async v => { if (!v || await confirm({ title: 'Give the phone full control?', body: 'Anyone holding your connected phone can then let AIs change files and run commands on this PC.', action: 'Give full control' })) setPhone({ control: v }) }} /></Field>}
  </>
}
