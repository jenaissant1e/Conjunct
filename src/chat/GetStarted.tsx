import { useEffect, useState } from 'react'
import { Download, LogIn } from 'lucide-react'
import { api } from '../lib/api'
import { useStore } from '../lib/store'
import type { ProviderId, ProviderStatus } from '../lib/types'
import { canInstall, getProvider } from '../shell/state'
import { Button, Logo } from '../ui'

const WHAT: Record<ProviderId, string> = {
  opencode: 'Works with an OpenCode plan or your own keys',
  claude: 'Works with a Claude Pro or Max plan',
  codex: 'Works with your ChatGPT plan',
  antigravity: 'Works with your Google account',
}

/** Shown on the home screen until the first AI is connected. One is enough. */
export function GetStarted() {
  const providers = useStore(s => s.providers), [busy, setBusy] = useState<ProviderId | null>(null)
  const needed = providers.length > 0 && !providers.some(p => p.enabled && (p.state === 'connected' || p.state === 'checking'))
  // Back from the download page or the sign-in window: look again.
  useEffect(() => {
    if (!needed) return
    let last = 0
    const look = () => {
      if (Date.now() - last < 5000) return
      last = Date.now()
      api.providersStatus(true).then(next => { useStore.setState({ providers: next }); if (next.some(p => p.state === 'connected')) void api.modelsList(true).catch(() => {}) }, () => {})
    }
    addEventListener('focus', look)
    return () => removeEventListener('focus', look)
  }, [needed])
  if (!needed) return null
  const act = async (p: ProviderStatus) => {
    setBusy(p.id)
    await useStore.getState().guard(() => (p.state === 'notInstalled' ? getProvider(p.id) : p.state === 'signedOut' ? api.providerLogin(p.id) : Promise.resolve(useStore.getState().setView('connections'))))
    setBusy(null)
  }
  return (
    <section className="ch-setup" aria-label="Connect your first AI">
      <p>Connect one AI to begin. You sign in with your own account in that company's own window, and Conjunct never sees your password.</p>
      <ul>{providers.map(p => (
        <li key={p.id}>
          <Logo brand={p.id} size={22} />
          <span><b>{p.name}</b><small>{p.state === 'notInstalled' && canInstall(p.id) && p.detail ? p.detail : WHAT[p.id]}</small></span>
          <Button size="s" variant={p.state === 'signedOut' ? 'primary' : 'soft'} loading={busy === p.id} icon={p.state === 'notInstalled' ? <Download size={14} /> : <LogIn size={14} />} onClick={() => void act(p)}>
            {p.state === 'notInstalled' ? (canInstall(p.id) ? 'Install' : 'Get it') : p.state === 'signedOut' ? 'Sign in' : 'Open Connections'}
          </Button>
        </li>
      ))}</ul>
      <p>Have an API key instead? <button type="button" className="sh-link" onClick={() => useStore.getState().setView('connections')}>Add it in Connections</button></p>
    </section>
  )
}
