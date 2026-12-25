import { useCallback, useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, Download, LogIn, RefreshCw } from 'lucide-react'
import { api, events } from '../lib/api'
import { useStore } from '../lib/store'
import type { Brand, ProviderId, ProviderStatus, Quota } from '../lib/types'
import { Button, cx, IconButton, Logo, Spinner, Switch } from '../ui'
import { ApiKeys } from './ApiKeys'
import { canInstall, getProvider, until } from './state'

const st = () => useStore.getState()
const setProviders = (providers: ProviderStatus[]) => useStore.setState({ providers })

function Limits({ quota, loading, name }: { quota: Quota[]; loading: boolean; name: string }) {
  if (!quota.length) return <p className="sh-muted">{loading ? <><Spinner size={13} /> Asking {name} for its limits</> : `${name} does not report its limits.`}</p>
  const groups = [...new Set(quota.map(q => q.group))]
  return (
    <div className="sh-limits">
      {groups.map(g => (
        <div key={g} className="sh-limit-group">
          <h4>{g}</h4>
          {quota.filter(q => q.group === g).map(q => {
            const used = Math.max(0, Math.min(100, q.usedPercent)), tone = used >= 90 ? 'is-bad' : used >= 75 ? 'is-warn' : ''
            return (
              <div key={q.window + q.label} className={cx('sh-limit', tone)}>
                <div className="sh-limit-row"><span>{q.label}</span><b>{Math.round(used)}% used</b></div>
                <div className="sh-meter" role="meter" aria-label={`${g}, ${q.label}`} aria-valuenow={Math.round(used)} aria-valuemin={0} aria-valuemax={100}><i style={{ transform: `scaleX(${used / 100})` }} /></div>
                {q.resetsAt && <small>{until(q.resetsAt)}</small>}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function ProviderRow({ p, quota, quotaLoading, reload }: { p: ProviderStatus; quota: Quota[]; quotaLoading: boolean; reload: (id: ProviderId) => Promise<void> }) {
  const [open, setOpen] = useState(false), [work, setWork] = useState<'check' | 'login' | 'switch' | null>(null)
  const run = async (w: NonNullable<typeof work>, fn: () => Promise<void>) => { setWork(w); await st().guard(fn); setWork(null) }
  const state = !p.enabled ? { t: 'Off', c: '' } : work === 'check' || p.state === 'checking' ? { t: 'Checking', c: '' } : p.state === 'connected' ? { t: 'Connected', c: 'is-ok' } : p.state === 'signedOut' ? { t: 'Signed out', c: 'is-warn' } : p.state === 'notInstalled' ? { t: 'Needs its program', c: 'is-warn' } : { t: 'Not working', c: 'is-bad' }
  const trouble = p.enabled && (p.state === 'signedOut' || p.state === 'notInstalled' || p.state === 'error')
  const flip = (on: boolean) => run('switch', async () => {
    const before = st().providers; setProviders(before.map(x => (x.id === p.id ? { ...x, enabled: on } : x)))
    try { await api.providerSetEnabled(p.id, on) } catch (e) { setProviders(before); throw e }
    setProviders(await api.providersStatus())
  })
  return (
    <li className={cx('sh-conn', open && 'is-open', !p.enabled && 'is-off')}>
      <div className="sh-conn-head">
        <button type="button" className="sh-conn-main" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="sh-conn-logo"><Logo brand={p.id as Brand} size={22} /></span>
          <span className="sh-conn-text"><span className="sh-conn-name">{p.name}</span><span className={cx('sh-conn-state', state.c)}>{state.t}</span></span>
          <ChevronDown size={15} className="sh-chev" />
        </button>
        <IconButton label={`Check ${p.name} again`} disabled={!!work} className={cx(work === 'check' && 'is-turning')} onClick={() => void run('check', () => reload(p.id))}><RefreshCw size={16} /></IconButton>
        <Switch label={`Use ${p.name}`} checked={p.enabled} disabled={work === 'switch'} onChange={b => void flip(b)} />
      </div>
      {trouble && (
        <div className="sh-conn-fix">
          <p className="selectable">{p.detail || (p.state === 'signedOut' ? `Sign in to use the AIs from ${p.name}.` : p.state === 'notInstalled' ? `Install ${p.name}, then check again.` : `${p.name} did not start.`)}</p>
          {p.state === 'signedOut' && <Button variant="primary" size="s" icon={<LogIn size={14} />} loading={work === 'login'} onClick={() => void run('login', () => api.providerLogin(p.id))}>Sign in</Button>}
          {p.state === 'notInstalled' && <Button variant="primary" size="s" icon={<Download size={14} />} onClick={() => void st().guard(() => getProvider(p.id))}>{canInstall(p.id) ? 'Install' : `Get ${p.name}`}</Button>}
          {p.state === 'error' && <Button size="s" icon={<RefreshCw size={14} />} loading={work === 'check'} onClick={() => void run('check', () => reload(p.id))}>Try again</Button>}
        </div>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="sh-conn-more" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: .08 } }} transition={{ duration: .2, ease: [.2, .8, .2, 1] }}>
            <dl className="sh-facts">
              {p.state === 'connected' && p.detail && <div><dt>Plan</dt><dd>{p.detail}</dd></div>}
              <div><dt>Version</dt><dd>{p.version ?? 'Unknown'}</dd></div>
              <div><dt>AIs</dt><dd>{p.enabled ? p.modelCount : 'Off'}</dd></div>
            </dl>
            {p.enabled && p.state === 'connected' && <Limits quota={quota} loading={quotaLoading} name={p.name} />}
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  )
}

export default function Connections() {
  const providers = useStore(s => s.providers), [quota, setQuota] = useState<Quota[]>([]), [loading, setLoading] = useState(true), [failed, setFailed] = useState(false)
  const loadQuota = useCallback(async () => { setLoading(true); try { setQuota(await api.quotaGet()); setFailed(false) } catch { setFailed(true) } setLoading(false) }, [])
  useEffect(() => {
    void loadQuota()
    let t = 0
    const every = setInterval(() => { if (document.visibilityState === 'visible') void loadQuota() }, 120_000), off = events.usage(() => { clearTimeout(t); t = window.setTimeout(() => void loadQuota(), 4000) })
    return () => { clearInterval(every); clearTimeout(t); void off.then(f => f()) }
  }, [loadQuota])
  const reload = useCallback(async (_: ProviderId) => { setProviders(await api.providersStatus(true)); void loadQuota(); void st().guard(async () => { await api.modelsList(true) }) }, [loadQuota])
  return (
    <div className="sh-page">
      <div className="sh-page-in">
        <header className="sh-page-head"><h1>Connections</h1><p>The AIs on this PC. Conjunct uses the sign-ins you already have and never sees your passwords.</p></header>
        {providers.length ? (
          <ul className="sh-conns">{providers.map(p => <ProviderRow key={p.id} p={p} quota={quota.filter(q => q.provider === p.id)} quotaLoading={loading} reload={reload} />)}</ul>
        ) : <div className="sh-conns sh-wait"><Spinner size={15} />Looking for the AIs on this PC</div>}
        {failed && <p className="sh-muted">The plan limits could not be read. <button type="button" className="sh-link" onClick={() => void loadQuota()}>Try again</button></p>}
        <ApiKeys />
      </div>
    </div>
  )
}
