import { useEffect, useState } from 'react'
import { BadgeCheck, Copy, ExternalLink, Search } from 'lucide-react'
import { openLink } from '../../chat/local'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { GithubProfile, Profile } from '../../lib/types'
import { plural } from '../../tools/usage'
import { Button, Dialog, Spinner, Switch, TextField } from '../../ui'
import { change } from './common'
import { GITHUB } from './githubMark'

export const GithubMark = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden><path d={GITHUB} /></svg>
type Found = GithubProfile & { avatar: string | null }

/** Puts a GitHub account on the profile: signed in with a short code, or found by username. */
export function GithubDialog({ p, open, onClose }: { p: Profile; open: boolean; onClose: () => void }) {
  const [can, setCan] = useState(false), [here, setHere] = useState<Found | null>(null), [name, setName] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [code, setCode] = useState<{ userCode: string; url: string } | null>(null), [found, setFound] = useState<Found | null>(null), [pic, setPic] = useState(false)
  useEffect(() => { if (!open) return; setName(''); setErr(''); setCode(null); setFound(null); setBusy(false); setPic(!p.avatar); setHere(null); let live = true; void api.githubCanSignIn().then(setCan, () => setCan(false)); void api.githubOnThisPc().then(x => { if (live) setHere(x) }, () => {}); return () => { live = false; void api.githubSignInStop() } }, [open])
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(''); try { await f() } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setCode(null) } finally { setBusy(false) } }
  const signIn = () => run(async () => { const c = await api.githubSignIn(); setCode(c); setFound(await api.githubSignInWait()); setCode(null) })
  const find = () => name.trim() && run(async () => setFound(await api.githubFind(name)))
  const save = () => run(async () => { const { avatar, ...github } = found!; if (await change({ profile: { ...p, name: p.name === 'You' && github.name ? github.name : p.name, avatar: pic && avatar ? avatar : p.avatar, github } })) onClose() })
  const copy = () => void navigator.clipboard.writeText(code!.userCode).then(() => useStore.getState().toast('Code copied', 'ok'))
  return (
    <Dialog open={open} onClose={onClose} title="Connect GitHub" width={420} footer={found && <><Button variant="ghost" onClick={() => setFound(null)}>Back</Button><Button variant="primary" loading={busy} onClick={() => void save()}>Add to profile</Button></>}>
      {found ? <div className="pf-hub">
        {found.avatar ? <img src={found.avatar} alt="" width={64} height={64} /> : <GithubMark size={48} />}
        <h3>{found.name || found.login}{found.verified && <BadgeCheck size={16} aria-label="Signed in" />}</h3><p>{found.login} · {plural(found.repos, 'repository', 'repositories')} · {plural(found.followers, 'follower')}</p>
        {found.avatar && <div className="pf-opt"><span>Use this picture on my profile</span><Switch label="Use this picture on my profile" checked={pic} onChange={setPic} /></div>}
      </div> : code ? <div className="pf-hub">
        <p>Enter this code on GitHub:</p><button type="button" className="pf-code" title="Copy" onClick={copy}>{code.userCode}<Copy size={15} /></button>
        <Button variant="primary" icon={<ExternalLink size={14} />} onClick={() => { copy(); openLink(code.url, true) }}>Copy and open GitHub</Button>
        <p className="sh-muted"><Spinner size={12} /> Waiting for you to finish on GitHub</p>
      </div> : <form className="pf-form" onSubmit={e => { e.preventDefault(); void find() }}>
        {here && <button type="button" className="pf-here" onClick={() => setFound(here)}>{here.avatar ? <img src={here.avatar} alt="" width={36} height={36} /> : <GithubMark size={30} />}<span><b>{here.login}</b><small>Signed in on this PC</small></span><em>Connect</em></button>}
        {can && <><Button variant={here ? undefined : 'primary'} loading={busy && !name} icon={<GithubMark size={15} />} onClick={() => void signIn()}>{here ? 'Another account, with a code' : 'Sign in with a code'}</Button></>}
        {(can || here) && <div className="pf-or">or</div>}
        <div className="pf-find"><TextField label="GitHub username" value={name} placeholder="octocat" spellCheck={false} onChange={e => setName(e.target.value)} /><Button type="submit" loading={busy && !!name} disabled={!name.trim()} icon={<Search size={14} />}>Find</Button></div>
        <p className="sh-muted">Only public information is read. Conjunct never sees your GitHub password.</p>
      </form>}
      {err && <p className="pf-err" role="alert">{err}</p>}
    </Dialog>
  )
}
