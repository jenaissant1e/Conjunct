import type { Settings } from '../../lib/types'
import { modeOf, startMode } from '../../chat/logic/access'
import { Button, Switch } from '../../ui'
import { ModelSelect } from '../Settings'
import { leaveSettings, openSettings } from '../state'
import { capsOf, change, Field } from './common'
/** Everything about the Code space in one place; settings that live elsewhere are one click away. */
export function Code({ s }: { s: Settings }) {
  const caps = capsOf(s), n = s.permissionRules?.length ?? 0
  return (
    <>
      <h2 className="sh-group">Your setup</h2>
      <Field title="Personal instructions" note={s.customInstructions.trim() ? 'Sent to every AI, in Chat and Code.' : 'None yet. Tell every AI how you like to work.'}><Button onClick={() => openSettings('defaults', 'Instructions for every AI')}>Edit</Button></Field>
      <Field title="Permission mode and rules" note={`New sessions start in ${modeOf(startMode(s)).label}. ${n ? `${n} ${n === 1 ? 'rule' : 'rules'}.` : 'No rules.'}`}><Button onClick={() => openSettings('permissions')}>Edit</Button></Field>
      <h2 className="sh-group">Code sessions</h2>
      <Field title="AI for new code sessions"><ModelSelect space="code" s={s} /></Field>
      <Field title="Review and undo changes" note="Saves your project before each turn, so you can undo what an AI changed."><Switch label="Review and undo changes" checked={caps.checkpoints} onChange={checkpoints => void change({ capabilities: { ...caps, checkpoints } })} /></Field>
      <Field title="Code theme and font"><Button onClick={() => openSettings('appearance', 'Code font')}>Open Appearance</Button></Field>
      <Field title="Bring in sessions from other apps" note="From Claude, OpenCode and Antigravity on this PC."><Button onClick={() => leaveSettings('transfer')}>Open</Button></Field>
      <Field title="Project memory" note="What your AIs remember about each project."><Button onClick={() => openSettings('memory')}>Open memory settings</Button></Field>
    </>
  )
}
