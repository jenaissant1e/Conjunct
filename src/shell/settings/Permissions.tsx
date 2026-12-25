import { Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { MODE_ICON, refreshSettings } from '../../chat/access'
import { ANTIGRAVITY_ASK, cleanPattern, EFFECTS, folderName, kindOf, KINDS, MODES, ruleProblem, sortRules, startMode } from '../../chat/logic/access'
import { api } from '../../lib/api'
import { useStore } from '../../lib/store'
import type { PermissionRule, Settings } from '../../lib/types'
import { Button, confirm, cx, Dialog, IconButton, Segmented, Select, TextField } from '../../ui'
import { change, Field } from './common'

const st = () => useStore.getState(), ALL = '*everywhere'
/** Starts from what is stored now: "Always allow" in a session may have added a rule since this screen opened. */
const save = async (fn: (l: PermissionRule[]) => PermissionRule[]) => {
  const now = await st().guard(() => api.settingsGet())
  return !!now && change({ permissionRules: fn(now.permissionRules ?? []) })
}
export function Permissions({ s }: { s: Settings }) {
  const rules = s.permissionRules ?? [], projects = useStore(x => x.projects), here = useStore(x => x.project?.path)
  const [edit, setEdit] = useState<PermissionRule | null>(null), [tried, setTried] = useState(false), [busy, setBusy] = useState(false), last = useRef<PermissionRule | null>(null); if (edit) last.current = edit
  useEffect(() => { void refreshSettings() }, [])
  const e = edit ?? last.current, isNew = !!e && !rules.some(r => r.id === e.id), k = kindOf(e?.kind ?? 'command'), others = rules.filter(r => r.id !== e?.id), problem = e ? ruleProblem(e, others) : null
  const open = (r: PermissionRule) => { setTried(false); setEdit(r) }
  const store = async () => {
    setTried(true); if (!edit || problem || busy) return
    const r = { ...edit, pattern: cleanPattern(edit.kind, edit.pattern) }; if (!r.project) delete r.project
    setBusy(true); const ok = await save(l => (l.some(x => x.id === r.id) ? l.map(x => (x.id === r.id ? r : x)) : [...l, r])); setBusy(false); if (ok) setEdit(null)
  }
  const remove = async (r: PermissionRule) => { if (await confirm({ title: 'Delete this rule?', body: <><code>{r.pattern}</code> then follows your other rules and the mode.</>, action: 'Delete rule', danger: true })) await save(l => l.filter(x => x.id !== r.id)) }
  const add = <Button icon={<Plus size={15} />} onClick={() => open({ id: crypto.randomUUID(), effect: 'allow', kind: 'command', pattern: '', project: here })}>New rule</Button>
  const places = [...new Set([here, e?.project, ...projects.map(p => p.path)].filter((p): p is string => !!p))]
  return (
    <>
      <Field title="Mode for new code sessions" note="You can change it in each session. Full access can only be chosen there." stack>
        <div className="sh-access" role="radiogroup" aria-label="Mode for new code sessions">
          {MODES.filter(m => m.id !== 'full').map(m => { const Icon = MODE_ICON[m.id]; return <button key={m.id} type="button" role="radio" aria-checked={startMode(s) === m.id} onClick={() => void change({ defaultAccess: m.id })}><i aria-hidden /><span><b><Icon size={14} aria-hidden /> {m.label}</b><small>{m.text}{m.id === 'ask' && ANTIGRAVITY_ASK.note && ` ${ANTIGRAVITY_ASK.note}`}</small></span></button> })}
        </div>
      </Field>
      <div className="sh-field" data-set="Rules">
        <div className="sh-set-top"><div className="sh-set-text"><h3>Rules</h3><p>Checked in this order: deny, ask, allow. If none fits, the mode decides.</p></div>{rules.length > 0 && add}</div>
        {rules.length ? (
          <ul className="sh-prompts sh-rules">{sortRules(rules).map(r => (
            <li key={r.id}><button type="button" className="sh-rule" onClick={() => open(r)}><span className={cx('sh-effect', `is-${r.effect}`)}>{EFFECTS.find(x => x.id === r.effect)?.label}</span><span className="sh-rule-text"><code>{r.pattern}</code><small title={r.project}>{kindOf(r.kind).label}, {r.project ? `only in ${folderName(r.project)}` : 'everywhere'}</small></span></button>
              <IconButton label={`Edit ${r.pattern}`} onClick={() => open(r)}><Pencil size={15} /></IconButton><IconButton label={`Delete ${r.pattern}`} onClick={() => void remove(r)}><Trash2 size={15} /></IconButton></li>
          ))}</ul>
        ) : <div className="sh-blank"><ShieldCheck size={20} /><p>No rules yet. The mode decides everything.</p>{add}</div>}
      </div>
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={isNew ? 'New rule' : 'Edit rule'} width={480} footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={busy} disabled={tried && !!problem} onClick={() => void store()}>Save rule</Button></>}>
        {e && <div className="sh-form">
          <div className="sh-pair"><span>What happens</span><Segmented label="What happens" value={e.effect} onChange={effect => setEdit({ ...e, effect })} options={EFFECTS.map(x => ({ value: x.id, label: x.label }))} /></div>
          <div className="sh-pair"><span>Applies to</span><Segmented label="Applies to" value={e.kind} onChange={kind => { setTried(false); setEdit({ ...e, kind }) }} options={KINDS.map(x => ({ value: x.id, label: x.label }))} /></div>
          <TextField data-autofocus label={k.field} className="sh-mono" value={e.pattern} placeholder={k.example} hint={k.hint} error={(tried && problem) || undefined} onChange={x => setEdit({ ...e, pattern: x.target.value })} onKeyDown={x => { if (x.key === 'Enter' && !x.nativeEvent.isComposing) { x.preventDefault(); void store() } }} />
          <div className="sh-pair"><span>Where</span><Select label="Where" value={e.project ?? ALL} onChange={v => setEdit({ ...e, project: v === ALL ? undefined : v })} options={[{ value: ALL, label: 'Everywhere' }, ...places.map(p => ({ value: p, label: p === here ? `This project (${folderName(p)})` : folderName(p), hint: p }))]} /></div>
        </div>}
      </Dialog>
    </>
  )
}
